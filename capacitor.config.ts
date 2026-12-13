import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.gagg.app',
  appName: 'GAGG',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
    backgroundColor: '#f6f6f4',
  },
  plugins: {
    // insets（状态栏/手势条/软键盘）由 MainActivity 统一接管并注入 CSS 变量，
    // 插件自身的处理会与之打架，这里关掉
    SystemBars: {
      insetsHandling: 'disable',
    },
  },
};

export default config;
