package dev.rock.realtimeaudio

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AudioEffect
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.util.Base64
import android.util.Log
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.math.log10
import kotlin.math.sqrt

private const val TAG = "RealtimeAudio"

private val HEADSETS = setOf(
  AudioDeviceInfo.TYPE_WIRED_HEADSET,
  AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
  AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
  AudioDeviceInfo.TYPE_USB_HEADSET,
  AudioDeviceInfo.TYPE_BLE_HEADSET,
)

private val VOICE: AudioAttributes = AudioAttributes.Builder()
  .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
  .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
  .build()

/**
 * Full-duplex PCM16 mono audio for the speech-to-speech call: echo-cancelled mic chunks go out as base64
 * (`onMic`), base64 reply chunks come in and play back to back. The device runs in communication mode so the
 * platform echo canceller can subtract the reply from the mic, which is what makes barge-in work on the speaker.
 */
class RealtimeAudioModule : Module() {
  private val am get() = appContext.reactContext?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager

  private var active = false
  private var prevMode = AudioManager.MODE_NORMAL
  private var prevSpeaker = false
  private var focus: AudioFocusRequest? = null

  @Volatile private var micOn = false
  private var mic: Thread? = null

  private val queue = LinkedBlockingQueue<ShortArray>()
  @Volatile private var playOn = false
  @Volatile private var flushReq = false
  private var player: Thread? = null
  private var outRate = 0

  override fun definition() = ModuleDefinition {
    Name("RealtimeAudio")
    Events("onMic", "onMicError", "onPlaybackLevel", "onPlaybackEnd")

    Function("begin") { begin() }
    Function("end") { end() }
    Function("startMic") { rate: Int, chunkMs: Int -> startMic(rate, chunkMs) }
    Function("stopMic") { stopMic() }
    Function("play") { audio: String, rate: Int -> play(audio, rate) }
    Function("flush") { flush() }

    // JS reloaded or the app is tearing down: give the audio mode back to the system
    OnDestroy { end() }
  }

  private fun begin() {
    if (active) return
    val a = am ?: return
    active = true
    prevMode = a.mode
    @Suppress("DEPRECATION")
    prevSpeaker = a.isSpeakerphoneOn
    if (Build.VERSION.SDK_INT >= 26) {
      focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(VOICE).build().also { a.requestAudioFocus(it) }
    }
    a.mode = AudioManager.MODE_IN_COMMUNICATION
    // communication mode defaults to the earpiece; a call held at arm's length wants the speaker, or the headset when there is one
    if (Build.VERSION.SDK_INT >= 31) {
      val devices = a.availableCommunicationDevices
      (devices.firstOrNull { it.type in HEADSETS } ?: devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER })?.let { a.setCommunicationDevice(it) }
    } else {
      @Suppress("DEPRECATION")
      a.isSpeakerphoneOn = a.getDevices(AudioManager.GET_DEVICES_OUTPUTS).none { it.type in HEADSETS }
    }
  }

  private fun end() {
    stopMic()
    stopPlayer()
    if (!active) return
    active = false
    val a = am ?: return
    if (Build.VERSION.SDK_INT >= 31) a.clearCommunicationDevice()
    @Suppress("DEPRECATION")
    a.isSpeakerphoneOn = prevSpeaker
    a.mode = prevMode
    if (Build.VERSION.SDK_INT >= 26) focus?.let { a.abandonAudioFocusRequest(it) }
    focus = null
  }

  private fun startMic(rate: Int, chunkMs: Int) {
    if (micOn) return
    val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    if (min <= 0) throw CodedException("ERR_MIC", "The microphone can't record at $rate Hz", null)
    val n = rate * chunkMs / 1000
    val rec = try {
      AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, n * 4))
    } catch (e: SecurityException) {
      throw CodedException("ERR_MIC_PERMISSION", "Microphone permission is off", e)
    }
    if (rec.state != AudioRecord.STATE_INITIALIZED) {
      rec.release()
      throw CodedException("ERR_MIC", "Couldn't open the microphone", null)
    }
    // VOICE_COMMUNICATION usually brings these already; asking again is harmless where it does
    val fx = listOfNotNull<AudioEffect>(
      if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(rec.audioSessionId) else null,
      if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(rec.audioSessionId) else null,
    ).onEach { it.enabled = true }
    try {
      rec.startRecording()
    } catch (e: IllegalStateException) {
      fx.forEach { it.release() }
      rec.release()
      throw CodedException("ERR_MIC", "The microphone is held by another app", e)
    }
    micOn = true
    mic = Thread({
      val buf = ShortArray(n)
      val bytes = ByteBuffer.allocate(n * 2).order(ByteOrder.LITTLE_ENDIAN)
      try {
        loop@ while (micOn) {
          var got = 0
          while (micOn && got < n) {
            val r = rec.read(buf, got, n - got)
            if (r < 0) {
              sendEvent("onMicError", mapOf("message" to "The microphone stopped (error $r)"))
              break@loop
            }
            got += r
          }
          if (got == 0) continue
          bytes.clear()
          bytes.asShortBuffer().put(buf, 0, got)
          sendEvent("onMic", mapOf("audio" to Base64.encodeToString(bytes.array(), 0, got * 2, Base64.NO_WRAP), "db" to dbfs(buf, got)))
        }
      } finally {
        rec.stop()
        rec.release()
        fx.forEach { it.release() }
      }
    }, "realtime-mic").apply { start() }
  }

  private fun stopMic() {
    micOn = false
    mic?.join(500)
    mic = null
  }

  private fun play(audio: String, rate: Int) {
    val bytes = Base64.decode(audio, Base64.DEFAULT)
    val pcm = ShortArray(bytes.size / 2)
    ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(pcm)
    if (player == null || rate != outRate) {
      stopPlayer()
      startPlayer(rate)
    }
    queue.offer(pcm)
  }

  /** Drops everything queued or buffered (barge-in). No `onPlaybackEnd` follows: the caller cut it off. */
  private fun flush() {
    queue.clear()
    flushReq = true
  }

  private fun startPlayer(rate: Int) {
    outRate = rate
    val min = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
    val track = AudioTrack.Builder()
      .setAudioAttributes(VOICE)
      .setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
      .setTransferMode(AudioTrack.MODE_STREAM)
      .setBufferSizeInBytes(maxOf(min, rate * 2 / 5)) // ~200 ms
      .build()
    flushReq = false
    playOn = true
    player = Thread({ runPlayer(track, rate) }, "realtime-player").apply { start() }
  }

  private fun stopPlayer() {
    playOn = false
    player?.join(500)
    player = null
    queue.clear()
  }

  /**
   * Writes non-blocking in 40 ms pieces so a flush or stop takes effect within one piece. Levels go out as pieces
   * are written, so they lead the speaker by the track buffer (~200 ms), which is close enough for the orb.
   */
  private fun runPlayer(track: AudioTrack, rate: Int) {
    val piece = rate / 25
    val bufferMs = track.bufferSizeInFrames * 1000L / rate
    var written = 0L // frames since the last flush; the head position resets with it
    var lastWrite = 0L
    var busy = false
    try {
      while (playOn) {
        if (flushReq) {
          flushReq = false
          track.pause()
          track.flush()
          written = 0
          if (busy) sendEvent("onPlaybackLevel", mapOf("level" to 0.0))
          busy = false
          continue
        }
        val chunk = queue.poll(20, TimeUnit.MILLISECONDS)
        if (chunk == null) {
          val head = track.playbackHeadPosition.toLong() and 0xFFFFFFFFL
          if (busy && (head >= written || System.currentTimeMillis() - lastWrite > bufferMs + 500)) {
            busy = false
            sendEvent("onPlaybackLevel", mapOf("level" to 0.0))
            sendEvent("onPlaybackEnd")
          }
          continue
        }
        if (track.playState != AudioTrack.PLAYSTATE_PLAYING) track.play()
        busy = true
        var off = 0
        while (off < chunk.size && playOn && !flushReq) {
          val n = minOf(piece, chunk.size - off)
          sendEvent("onPlaybackLevel", mapOf("level" to minOf(1.0, rms(chunk, off, n) * 4)))
          var w = 0
          while (w < n && playOn && !flushReq) {
            val r = track.write(chunk, off + w, n - w, AudioTrack.WRITE_NON_BLOCKING)
            if (r < 0) {
              Log.w(TAG, "AudioTrack.write failed: $r")
              break
            }
            if (r == 0) Thread.sleep(5) else w += r
          }
          if (w < n && !flushReq && playOn) break // write error: drop the rest of this chunk
          off += n
          written += w
          lastWrite = System.currentTimeMillis()
        }
      }
    } catch (e: InterruptedException) {
      // stopping
    } finally {
      track.release()
    }
  }
}

private fun rms(s: ShortArray, off: Int, n: Int): Double {
  if (n <= 0) return 0.0
  var sum = 0.0
  for (i in off until off + n) {
    val v = s[i] / 32768.0
    sum += v * v
  }
  return sqrt(sum / n)
}

private fun dbfs(s: ShortArray, n: Int): Double {
  val r = rms(s, 0, n)
  return if (r > 0) 20 * log10(r) else -100.0
}
