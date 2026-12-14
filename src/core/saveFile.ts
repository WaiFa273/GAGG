import { Capacitor, registerPlugin } from '@capacitor/core';

interface SaveFilePlugin {
  save(o: { filename: string; data: string; mime: string }): Promise<{ uri: string }>;
}

const SaveFile = registerPlugin<SaveFilePlugin>('SaveFile');

/** 原生环境才有系统「另存为」选择器 */
export const canSaveWithPicker = Capacitor.isNativePlatform();

function toBase64(u8: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    s += String.fromCharCode(...u8.subarray(i, i + chunk));
  }
  return btoa(s);
}

/** 调起系统文件选择器保存，用户自选位置。取消时抛错。 */
export async function saveWithPicker(filename: string, bytes: Uint8Array, mime: string): Promise<void> {
  await SaveFile.save({ filename, data: toBase64(bytes), mime });
}
