import {BottomTabBar} from '@react-navigation/bottom-tabs';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import React, {useCallback, useRef, useState} from 'react';
import {StyleSheet, View} from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import {SETTINGS_ICON} from '../components/SettingsButton';
import {useDeveloperMode} from '../developer/DeveloperModeContext';
import {ConfigScreen} from '../screens/ConfigScreen';
import {ConnectScreen} from '../screens/ConnectScreen';
import {ConsoleScreen} from '../screens/ConsoleScreen';
import {HomeScreen} from '../screens/HomeScreen';
import {SatelliteUiScreen} from '../screens/SatelliteUiScreen';
import {SatellitesListScreen} from '../screens/SatellitesListScreen';
import {ServersScreen} from '../screens/ServersScreen';
import {SettingsScreen} from '../screens/SettingsScreen';
import {useServers} from '../servers/ServersContext';
import {tokens, useAccent} from '../theme';
import {AudioHost} from '../media/AudioHost';
import {AudioDisc, AudioFlight} from '../media/ui/AudioDisc';
import {FullPlayer} from '../media/ui/FullPlayer';
import {MiniPlayer} from '../media/ui/MiniPlayer';
import {PlayerAccent} from '../media/ui/PlayerAccent';
import {TopBarSlot, TopBarSlotProvider} from '../components/TopBarSlot';
import {FloatingPlayerInsetProvider} from '../components/FloatingPlayerInset';
import {MediaCleanupScreen} from '../cleanup/MediaCleanupScreen';
import {MediaSyncScreen} from '../sync/MediaSyncScreen';
import {DownloadsScreen} from '../media/ui/DownloadsScreen';
import {TransfersScreen} from '../transfers/TransfersScreen';
import {createPagerTabNavigator} from './PagerTabs';

export type MainTabParamList = {
  Overview: undefined;
  Satellites: undefined;
  Console: undefined;
  Config: undefined;
  Settings: undefined;
};

export type SatellitesStackParamList = {
  SatellitesList: undefined;
  /** Any Satellite's declarative interface (its ui.json, UI contract 1.0 -
   * see docs/reference/ui-contract.md): one page of it, with the page's params.
   * `revision` is the one GET /api/satellites reported, so a cached copy of
   * exactly that document opens without a request. */
  SatelliteUi: {name: string; page?: string; params?: Record<string, any>; revision?: string | null};
  /** The app's own sync screen (client capability device.media-sync), opened by a document's
   * sync action for that document's provider. */
  MediaSync: {satellite?: string; capability?: string} | undefined;
  /** The app's own clean-up screen (client capability device.media-cleanup), opened by a
   * document's sync action for that document's media.cleanup provider. */
  MediaCleanup: {satellite?: string; capability?: string} | undefined;
  /** The tracks kept on the phone (client capability media.audio-offline), opened by a
   * document's sync action for its audio.library provider. */
  AudioDownloads: {satellite?: string; capability?: string} | undefined;
  /** The app's own transfers screen (client capability device.transfers) for one Satellite's
   * downloads and uploads on one server, opened from a shared interface's header button. */
  Transfers: {owner: string};
};

export type SettingsStackParamList = {
  SettingsHome: undefined;
  Servers: undefined;
  AddServer: {name?: string; address?: string} | undefined;
  /** The same sync screen, for the server's own media.sync provider. */
  MediaSync: {satellite?: string; capability?: string} | undefined;
};

const Tab = createPagerTabNavigator<MainTabParamList>();
const SatellitesStackNav = createNativeStackNavigator<SatellitesStackParamList>();
const SettingsStackNav = createNativeStackNavigator<SettingsStackParamList>();

const stackScreenOptions = {
  headerStyle: {backgroundColor: tokens.palette.bg},
  headerTintColor: tokens.palette.text,
  headerTitleStyle: {fontFamily: tokens.type.title.fontFamily, fontWeight: '700' as const},
  headerShadowVisible: false,
  contentStyle: {backgroundColor: tokens.palette.bg},
  // the same top-right slot every screen title has (the playing cover's disc)
  headerRight: () => <TopBarSlot />,
};

/** The Satellites stack's navigation once it is shown, so the audio host can open a page of a
 * Satellite's shared interface on top of it from anywhere (AudioHost's openPage). */
const satellitesStack: {current: any} = {current: null};

/** "Satellites" tab's own stack: the list, then whichever Satellite the
 * user opens - see "Fully modular satellite mobile architecture" in the
 * task brief. Nothing here names a specific Satellite. */
function SatellitesStack() {
  return (
    <SatellitesStackNav.Navigator
      screenOptions={stackScreenOptions}
      screenListeners={({navigation}) => {
        satellitesStack.current = navigation;
        return {};
      }}>
      <SatellitesStackNav.Screen name="SatellitesList" component={SatellitesListScreen} options={{title: 'Satellites', headerShown: false}} />
      <SatellitesStackNav.Screen name="SatelliteUi" component={SatelliteUiScreen} />
      <SatellitesStackNav.Screen name="MediaSync" component={MediaSyncScreen} options={{title: 'Phone backup'}} />
      <SatellitesStackNav.Screen name="MediaCleanup" component={MediaCleanupScreen} options={{title: 'Free up space'}} />
      <SatellitesStackNav.Screen name="AudioDownloads" component={DownloadsScreen} options={{title: 'Downloads'}} />
      <SatellitesStackNav.Screen name="Transfers" component={TransfersScreen} options={{title: 'Transfers'}} />
    </SatellitesStackNav.Navigator>
  );
}

/** "Settings" tab's own stack: app settings, then server management and
 * (reached from there) adding a server - with a real back button, per
 * "Server address screen" in the task brief. */
function SettingsStack() {
  const {addAndActivate} = useServers();
  return (
    <SettingsStackNav.Navigator screenOptions={stackScreenOptions}>
      <SettingsStackNav.Screen name="SettingsHome" component={SettingsScreen} options={{title: 'Settings', headerShown: false}} />
      <SettingsStackNav.Screen name="Servers" component={ServersScreen} options={{title: 'Servers'}} />
      <SettingsStackNav.Screen name="MediaSync" component={MediaSyncScreen} options={{title: 'Phone backup'}} />
      <SettingsStackNav.Screen name="AddServer" options={{headerShown: false}}>
        {({navigation, route}) => (
          <ConnectScreen
            initialName={route.params?.name}
            initialAddress={route.params?.address}
            onBack={() => navigation.goBack()}
            onConnect={async (name, url) => {
              await addAndActivate(name, url);
              // addAndActivate makes the new server active, which remounts
              // AuthProvider/RootNavigator above this whole tab bar (see
              // App.tsx) - there is deliberately nothing left to navigate
              // back to once that happens. If this add is later backed out
              // of from the Auth page, App.tsx's ServersGate resumes this
              // exact screen (via `resumeAddServerParams`/`route.params`
              // above) with what was typed still filled in.
            }}
          />
        )}
      </SettingsStackNav.Screen>
    </SettingsStackNav.Navigator>
  );
}

// One Feather icon name per tab: thin strokes, like Mission Control's sidebar. The server's
// Configuration (Config) takes StarCore's settings gear, the one Mission Control's Configuration
// shows (.sc-gear); the app's own Settings take sliders, so the two never look alike.
const TAB_ICONS: Record<keyof MainTabParamList, string> = {
  Overview: 'home',
  Satellites: 'radio',
  Console: 'terminal',
  Config: SETTINGS_ICON,
  Settings: 'sliders',
};

function tabIcon(name: keyof MainTabParamList) {
  return ({color, size}: {color: string; size: number}) => <Icon name={TAB_ICONS[name]} color={color} size={size} />;
}

/**
 * Bottom tabs - exactly the five destinations in "New mobile bottom
 * navigation" in the task brief. Individual Satellites are never their own
 * tab; they live inside the Satellites tab's own stack. The shared audio
 * player (AudioHost, docs/reference/media-audio.md) lives above all of them, so changing
 * tabs or screens never stops playback, and its mini-player floats over every
 * tab, above the tab bar.
 */
export function MainTabs() {
  const {color: accent} = useAccent();
  // Console and Config are developer tools: their tabs exist only in Developer Mode (their
  // routes stay as protected as ever - see DeveloperModeContext)
  const {enabled: developer} = useDeveloperMode();
  // the mini-player floats over the screens just above the tab bar, so it needs the bar's height
  const [tabBarHeight, setTabBarHeight] = useState(0);
  // and the screens leave its measured height (0 while it is hidden) at the end of their scrolling
  const [playerHeight, setPlayerHeight] = useState(0);
  // the tabs' navigation, from the tab bar: the audio host opens a Satellite's page through it
  const tabs = useRef<any>(null);
  const openPage = useCallback((satellite: string, page: string, params: Record<string, string>) => {
    const target = {name: satellite, page, params};
    const stack = satellitesStack.current;
    if (stack) {
      tabs.current?.navigate('Satellites');
      stack.push('SatelliteUi', target);
    } else {
      tabs.current?.navigate('Satellites', {screen: 'SatelliteUi', params: target, initial: false});
    }
  }, []);
  return (
    <AudioHost openPage={openPage}>
      <TopBarSlotProvider component={AudioDisc}>
      <FloatingPlayerInsetProvider value={playerHeight > 0 ? playerHeight + tokens.space.sm : 0}>
      <View style={styles.fill}>
      {/* the tabs are pages side by side that a sideways swipe drags, as a launcher's home
          screens (PagerTabs.tsx) */}
      <Tab.Navigator
      tabBar={props => {
        tabs.current = props.navigation;
        return (
        <>
          <View onLayout={event => setTabBarHeight(event.nativeEvent.layout.height)}>
            <BottomTabBar {...props} />
          </View>
          <PlayerAccent>
            <FullPlayer />
          </PlayerAccent>
        </>
        );
      }}
      screenOptions={{
        headerShown: false,
        tabBarStyle: {backgroundColor: tokens.palette.bg, borderTopColor: tokens.palette.line},
        tabBarActiveTintColor: accent,
        tabBarInactiveTintColor: tokens.palette.text2,
      }}>
      <Tab.Screen name="Overview" component={HomeScreen} options={{title: 'Home', tabBarIcon: tabIcon('Overview')}} />
      <Tab.Screen name="Satellites" component={SatellitesStack} options={{tabBarIcon: tabIcon('Satellites')}} />
      {developer && <Tab.Screen name="Console" component={ConsoleScreen} options={{tabBarIcon: tabIcon('Console')}} />}
      {developer && <Tab.Screen name="Config" component={ConfigScreen} options={{tabBarIcon: tabIcon('Config')}} />}
      <Tab.Screen name="Settings" component={SettingsStack} options={{tabBarIcon: tabIcon('Settings')}} />
      </Tab.Navigator>
      {/* drawn over the screens rather than inside the tab bar's area, so what is underneath
          shows around its rounded edges */}
      <View
        pointerEvents="box-none"
        style={[styles.floating, {bottom: tabBarHeight}]}
        onLayout={event => setPlayerHeight(Math.round(event.nativeEvent.layout.height))}>
        <PlayerAccent>
          <MiniPlayer />
        </PlayerAccent>
      </View>
      <AudioFlight />
      </View>
      </FloatingPlayerInsetProvider>
      </TopBarSlotProvider>
    </AudioHost>
  );
}

const styles = StyleSheet.create({fill: {flex: 1}, floating: {position: 'absolute', left: 0, right: 0}});
