import { withBackgroundWork } from '@/lib/chatBackground';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import * as Sharing from 'expo-sharing';

import type { Attachment } from '@/lib/db';
import { hx } from '@/lib/haptics';
import { phoneSettings } from '@/lib/platform';
import { toast } from '@/store/ui';

/** Saves to the photo library with a toast either way; resolves true when saved. */
export async function saveImage(a: Attachment): Promise<boolean> {
  return withBackgroundWork('Saving image', () => saveImageImpl(a));
}

async function saveImageImpl(a: Attachment): Promise<boolean> {
  try {
    const { granted } = await requestPermissionsAsync(true, ['photo']);
    if (!granted) {
      toast(`Allow photo access in ${phoneSettings} to save images`, { kind: 'error' });
      return false;
    }
    await Asset.create(a.uri);
    hx.success();
    toast('Saved to Photos');
    return true;
  } catch (e: any) {
    toast(`Couldn't save: ${e?.message ?? e}`, { kind: 'error' });
    return false;
  }
}

export const shareImage = (a: Attachment) => Sharing.shareAsync(a.uri, { mimeType: a.mime }).catch(() => {});
