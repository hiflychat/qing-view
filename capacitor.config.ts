import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'net.ggff.hifly512.qingview',
  appName: 'Qing View',
  webDir: 'dist',
  android: {
    backgroundColor: '#222233',
    allowMixedContent: false,
  },
  plugins: {
    LocalNotifications: {
      smallIcon: 'ic_stat_qingview',
      iconColor: '#6ee7b7',
    },
  },
};

export default config;
