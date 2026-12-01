import {NativeStackScreenProps} from '@react-navigation/native-stack';
import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {Alert, FlatList, Pressable, StyleSheet, Text, View} from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import {Glyph} from '../components/Glyph';
import {useAuth} from '../auth/AuthContext';
import {useServers} from '../servers/ServersContext';
import {SatellitesApi} from '../satellites/api';
import {describeInstall, installUrl} from '../satellites/addons';
import {canUploadFiles, pickFiles, uploadFile} from '../files';
import type {PickedFile} from '../files';
import {getCachedSatellites, setCachedSatellites} from '../satellites/cache';
import {STATUS_LABELS, satelliteIcon, statusDotColor} from '../satellites/icons';
import type {SatelliteSummary} from '../satellites/types';
import {ScreenTitle} from '../components/ScreenTitle';
import {opensSharedInterface} from './HomeScreen';
import {Surface} from '../components/Surface';
import {tokens, useAccent, useTopInset} from '../theme';
import type {SatellitesStackParamList} from '../navigation/MainTabs';
import {FloatingPlayerSpacer} from '../components/FloatingPlayerInset';

const {palette, space, type} = tokens;

/** The same words as Mission Control's (docs/satellites/README.md, "Add-ons"). */
export const ADDON_NOTICE =
  'Add-on: its code is not verified by StarCore and runs with the same rights as the server. ' +
  'Only install what you have read or whose author you trust.';

type Props = NativeStackScreenProps<SatellitesStackParamList, 'SatellitesList'>;

/**
 * "Satellites" tab - lists whatever the *currently selected* server
 * reports (see "Fully modular satellite mobile architecture" in the task
 * brief): this screen never hard-codes a satellite's name. Individual
 * satellites are opened inside this section (their ui.json in SatelliteUiScreen),
 * never added as their own bottom tab.
 */
export function SatellitesListScreen({navigation}: Props) {
  const {client, state: authState} = useAuth();
  const sessionToken = authState?.status === 'signed-in' ? authState.session.token : null;
  const {activeServer} = useServers();
  const {color: accent} = useAccent();
  const top = useTopInset();
  const api = useMemo(() => new SatellitesApi(client), [client]);

  const [satellites, setSatellites] = useState<SatelliteSummary[] | null>(null);
  const [isCache, setIsCache] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // what the last add-on sent became: ready for a restart, or why it was refused
  const [installMessage, setInstallMessage] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  const load = useCallback(async () => {
    if (!activeServer) {
      return;
    }
    const cached = await getCachedSatellites(activeServer.id);
    if (cached) {
      setSatellites(cached);
      setIsCache(true);
    }
    try {
      const live = await api.list();
      setSatellites(live);
      setIsCache(false);
      setError(null);
      await setCachedSatellites(activeServer.id, live);
    } catch (err: any) {
      if (!cached) {
        setError(err?.message || 'Could not load Satellites.');
      }
      // else: keep showing the cached list (isCache stays true) - see
      // "If a server is temporarily unavailable" in the task brief
    }
  }, [api, activeServer]);

  useEffect(() => {
    load();
  }, [load]);

  // Install add-on: a .zip picked with the system document picker, sent after the add-on
  // warning; the server checks it now and installs it at its next restart
  const installAddon = useCallback(async () => {
    if (!activeServer) {
      return;
    }
    let picked: PickedFile[];
    try {
      picked = await pickFiles(false);
    } catch (err: any) {
      setInstallMessage(err?.message || 'The file picker could not be opened.');
      return;
    }
    const file = picked[0];
    if (!file) {
      return; // the picker was closed
    }
    const confirmed = await new Promise<boolean>(resolve =>
      Alert.alert(
        'Install add-on',
        `${ADDON_NOTICE}\n\nInstall ${file.name}?`,
        [
          {text: 'Cancel', style: 'cancel', onPress: () => resolve(false)},
          {text: 'Install', onPress: () => resolve(true)},
        ],
        {cancelable: true, onDismiss: () => resolve(false)},
      ),
    );
    if (!confirmed) {
      return;
    }
    setInstalling(true);
    setInstallMessage(`Sending ${file.name}…`);
    try {
      const answer = await uploadFile(file, {
        uri: installUrl(activeServer.baseUrl, file.name),
        headers: sessionToken ? {Authorization: `Bearer ${sessionToken}`} : {},
      });
      setInstallMessage(describeInstall(answer.status, answer.payload));
    } catch (err: any) {
      setInstallMessage(describeInstall(0, err?.message ? {error: `Sending the add-on failed: ${err.message}`} : null));
    } finally {
      setInstalling(false);
    }
    load();
  }, [activeServer, sessionToken, load]);

  // and again on coming back to this tab, so an updated Satellite (a new
  // ui.json revision, say) is picked up without restarting the app
  useEffect(() => navigation.addListener?.('focus', load), [navigation, load]);

  return (
    <View style={styles.screen}>
      <FlatList
        ListFooterComponent={<FloatingPlayerSpacer />}
        // a satellite shown as a section of another is opened from there,
        // not listed on its own
        data={(satellites ?? []).filter(item => !item.section_of)}
        keyExtractor={item => item.name}
        contentContainerStyle={[styles.list, {paddingTop: top + space.xl}]}
        ListHeaderComponent={
          <View style={styles.header}>
            <ScreenTitle eyebrow={activeServer?.name ? `StarCore · ${activeServer.name}` : 'StarCore'} title="Satellites" developerToggle />
            {isCache && <Text style={[type.caption, styles.offline]}>Showing cached data - offline</Text>}
            {error && <Text style={styles.error}>{error}</Text>}
            {canUploadFiles() && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Install add-on"
                disabled={installing}
                onPress={installAddon}
                style={({pressed}) => [styles.installButton, {borderColor: accent}, (pressed || installing) && styles.pressed]}>
                <Text style={[styles.installText, {color: accent}]}>Install add-on</Text>
              </Pressable>
            )}
            {installMessage && <Text style={styles.installMessage}>{installMessage}</Text>}
          </View>
        }
        renderItem={({item}) => {
          // a ui.json the Engine validated (UI contract 1.x) - drawn by the
          // generic SatelliteUiScreen, so a new Satellite needs no app change.
          // The Satellites this one hosts (section_of) are not listed: they are opened from inside it.
          const openable = opensSharedInterface(item);
          const addon = item.origin === 'addon';
          return (
          <Pressable
            disabled={!openable}
            accessibilityRole="button"
            accessibilityLabel={
              (openable ? `Open ${item.name}` : `${item.name}, no mobile interface yet`) +
              (addon ? ', add-on, code not verified by StarCore' : '')
            }
            style={({pressed}) => pressed && styles.pressed}
            onPress={() => navigation.navigate('SatelliteUi', {name: item.name, revision: item.ui?.revision})}>
            <Surface style={styles.card}>
              <View style={styles.row}>
                <Glyph name={satelliteIcon(item)} icons={item.icons ?? null} size={20} color={accent} />
                <Text style={[type.title, styles.name]} numberOfLines={1}>
                  {item.name}
                </Text>
                {addon && (
                  <View style={styles.addonPill}>
                    <Text style={styles.addonPillText}>Add-on</Text>
                  </View>
                )}
                <View style={[styles.dot, {backgroundColor: statusDotColor(item.status)}]} />
                <Text style={type.caption}>{STATUS_LABELS[item.status] ?? item.status}</Text>
                {openable && <Icon name="chevron-right" size={20} color={palette.text3} />}
              </View>
              <Text style={type.body} numberOfLines={2}>
                {item.description}
              </Text>
              {addon && <Text style={styles.addonNotice}>{ADDON_NOTICE}</Text>}
              {!openable && <Text style={styles.noUi}>No mobile interface yet</Text>}
            </Surface>
          </Pressable>
          );
        }}
        ListEmptyComponent={
          satellites !== null ? <Text style={type.body}>No Satellites are loaded on this server.</Text> : null
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {flex: 1, backgroundColor: palette.bg},
  list: {paddingHorizontal: space.lg, paddingBottom: space.xxl, gap: space.md},
  header: {gap: space.sm, marginBottom: space.sm},
  card: {gap: space.md},
  row: {flexDirection: 'row', alignItems: 'center', gap: space.sm},
  name: {flex: 1, marginLeft: space.xs},
  dot: {width: 6, height: 6, borderRadius: 3},
  offline: {color: palette.text3},
  error: {color: palette.danger, fontSize: 13},
  noUi: {...type.caption, color: palette.text3},
  addonPill: {
    borderWidth: 1,
    borderColor: palette.warn,
    borderRadius: 999,
    paddingHorizontal: space.sm,
    paddingVertical: 1,
  },
  addonPillText: {...type.caption, color: palette.warn},
  addonNotice: {...type.caption, color: palette.warn},
  installButton: {
    alignSelf: 'flex-start',
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: 'center',
  },
  installText: {fontSize: 14, fontWeight: '600'},
  installMessage: {...type.caption, color: palette.text2},
  pressed: {opacity: 0.85},
});
