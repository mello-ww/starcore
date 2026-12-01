import {NativeStackScreenProps} from '@react-navigation/native-stack';
import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {FlatList, Pressable, StyleSheet, Text, View} from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import {Glyph} from '../components/Glyph';
import {useAuth} from '../auth/AuthContext';
import {useServers} from '../servers/ServersContext';
import {SatellitesApi} from '../satellites/api';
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
  const {client} = useAuth();
  const {activeServer} = useServers();
  const {color: accent} = useAccent();
  const top = useTopInset();
  const api = useMemo(() => new SatellitesApi(client), [client]);

  const [satellites, setSatellites] = useState<SatelliteSummary[] | null>(null);
  const [isCache, setIsCache] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
  pressed: {opacity: 0.85},
});
