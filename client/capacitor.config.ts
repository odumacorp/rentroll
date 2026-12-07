import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.odumacorp.rentroll',
  appName: 'RentRoll',
  webDir: 'dist-app',
  backgroundColor: '#0b1220',
  android: { allowMixedContent: false },
  ios: { contentInset: 'always' },
}
export default config
