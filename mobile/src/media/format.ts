export function duration(seconds: number | null | undefined): string {
  const total = Math.max(0, Math.floor(seconds ?? 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

export function longDuration(seconds: number | null | undefined): string {
  const minutes = Math.round((seconds ?? 0) / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

export function bytes(size: number): string {
  if (size < 1024 * 1024) {
    return `${Math.round(size / 1024)} KB`;
  }
  if (size < 1024 ** 3) {
    return `${(size / 1024 / 1024).toFixed(1)} MB`;
  }
  return `${(size / 1024 ** 3).toFixed(2)} GB`;
}

export function trackCount(value: number | unknown[]): number {
  return Array.isArray(value) ? value.length : Number(value) || 0;
}

/** What the full player's header says about where the queue came from. A playback context is a
 * machine value ("album:<id>", "radio:<id>", "library:downloads"), kept for history and radio
 * rules, so it is never shown as it is: only what can be named from it, else "Now playing". */
export function contextLabel(context: string | null | undefined, album?: string | null): string {
  if (!context) {
    return 'Now playing';
  }
  if (context === 'library:downloads') {
    return 'Downloads';
  }
  if (context.startsWith('radio:')) {
    return 'Radio';
  }
  if (context.startsWith('album:') && album) {
    return album;
  }
  return context.includes(':') ? 'Now playing' : context;
}
