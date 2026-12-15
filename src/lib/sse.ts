/** Incremental Server-Sent Events parser: feed raw text chunks, receive each event's `data` payload. */
export function createSSEParser(onData: (data: string) => void) {
  let buf = '';
  let data: string[] = [];

  const line = (l: string) => {
    if (l === '') {
      if (data.length) onData(data.join('\n'));
      data = [];
      return;
    }
    if (l.startsWith(':')) return;
    if (l.startsWith('data:')) data.push(l.slice(5).replace(/^ /, ''));
  };

  return {
    push(chunk: string) {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        line(buf.slice(0, i).replace(/\r$/, ''));
        buf = buf.slice(i + 1);
      }
    },
    end() {
      if (buf) line(buf.replace(/\r$/, ''));
      buf = '';
      line('');
    },
  };
}
