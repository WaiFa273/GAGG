import { db } from './db';

const cache = new Map<string, string>();

/** 把 IndexedDB 里的图片 Blob 转成可渲染的 objectURL（带缓存） */
export async function getImageUrl(packId: string, path: string): Promise<string | null> {
  const clean = path.replace(/^\.\//, '');
  const key = `${packId}:${clean}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const rec = await db.images.get(key);
  if (!rec) return null;
  const url = URL.createObjectURL(rec.blob);
  cache.set(key, url);
  return url;
}

export function clearImageCache() {
  for (const url of cache.values()) URL.revokeObjectURL(url);
  cache.clear();
}
