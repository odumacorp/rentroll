import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, BackHandler, Image, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { WebView as RNWebView, type WebViewNavigation } from 'react-native-webview'
import Constants from 'expo-constants'

// Where the RentRoll site lives. Override with EXPO_PUBLIC_APP_URL (e.g. your hosted server) when starting Expo.
const APP_URL: string = process.env.EXPO_PUBLIC_APP_URL ?? (Constants.expoConfig?.extra?.appUrl as string)
const HOST = new URL(APP_URL).host
// react-native-webview's published typings lag behind this React Native version; props are checked at runtime by the library
const WebView = RNWebView as any

export default function App() {
  const web = useRef<any>(null)
  const [canGoBack, setCanGoBack] = useState(false)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  const onNav = useCallback((n: WebViewNavigation) => setCanGoBack(n.canGoBack), [])
  // Android hardware back goes back in the web app before closing it
  useEffect(() => {
    if (Platform.OS !== 'android') return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { if (canGoBack) { web.current?.goBack(); return true } return false })
    return () => sub.remove()
  }, [canGoBack])

  return (
    <SafeAreaProvider>
      <SafeAreaView style={s.root} edges={['top', 'left', 'right']}>
        <StatusBar style="light" />
        {failed ? (
          <View style={s.center}>
            <Image source={require('./assets/oduma-logo.png')} style={s.logo} />
            <Text style={s.title}>Can't reach RentRoll</Text>
            <Text style={s.sub}>Check your internet connection and try again.</Text>
            <Pressable style={s.btn} onPress={() => { setFailed(false); setLoading(true); web.current?.reload() }}><Text style={s.btnText}>Try again</Text></Pressable>
          </View>
        ) : (
          <WebView
            ref={web}
            source={{ uri: APP_URL }}
            style={s.web}
            // lets the site know it is running inside the app (hides the "download the app" section)
            applicationNameForUserAgent="RentRollApp"
            allowsBackForwardNavigationGestures
            pullToRefreshEnabled
            sharedCookiesEnabled
            domStorageEnabled
            javaScriptEnabled
            allowsInlineMediaPlayback
            setSupportMultipleWindows={false}
            startInLoadingState={false}
            onNavigationStateChange={onNav}
            onLoadEnd={() => setLoading(false)}
            onError={() => setFailed(true)}
            onHttpError={(e: { nativeEvent: { statusCode: number } }) => e.nativeEvent.statusCode >= 500 && setFailed(true)}
            // links to other sites open in the phone's browser
            onShouldStartLoadWithRequest={(r: { url: string }) => {
              try {
                const u = new URL(r.url)
                if (u.protocol === 'about:' || u.protocol === 'blob:' || u.protocol === 'data:' || u.host === HOST || u.host.endsWith('localhost')) return true
                Linking.openURL(r.url); return false
              } catch { return true }
            }}
          />
        )}
        {loading && !failed && <View style={s.loading} pointerEvents="none"><Image source={require('./assets/oduma-logo.png')} style={s.logo} /><ActivityIndicator color="#5eead4" style={{ marginTop: 18 }} /></View>}
      </SafeAreaView>
    </SafeAreaProvider>
  )
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0b1220' },
  web: { flex: 1, backgroundColor: '#0b1220' },
  loading: { ...StyleSheet.absoluteFill, backgroundColor: '#0b1220', alignItems: 'center', justifyContent: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  logo: { width: 96, height: 96, borderRadius: 48 },
  title: { color: '#fff', fontSize: 22, fontWeight: '700', marginTop: 20 },
  sub: { color: '#94a3b8', marginTop: 8, textAlign: 'center' },
  btn: { marginTop: 24, backgroundColor: '#0d9488', paddingVertical: 13, paddingHorizontal: 28, borderRadius: 12 },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 16 },
})
