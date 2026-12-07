// Web preview of the wrapper (`w` in Expo). react-native-webview is native-only, so the browser shows the site in a frame.
import Constants from 'expo-constants'

const APP_URL: string = process.env.EXPO_PUBLIC_APP_URL ?? (Constants.expoConfig?.extra?.appUrl as string)

export default function App() {
  return <iframe src={APP_URL} title="RentRoll" style={{ position: 'fixed', inset: 0, width: '100%', height: '100%', border: 0 }} />
}
