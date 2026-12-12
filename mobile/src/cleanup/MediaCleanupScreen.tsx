import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, FlatList, Image, Pressable, StyleSheet, Text, View} from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import {useAuth} from '../auth/AuthContext';
import {Button} from '../components/Button';
import {FloatingPlayerSpacer, useFloatingPlayerInset} from '../components/FloatingPlayerInset';
import {StarSwitch} from '../components/StarSwitch';
import {Surface} from '../components/Surface';
import {bytes} from '../media/format';
import {UiApi} from '../satellites/ui/api';
import type {CapabilityProvider} from '../satellites/ui/contract';
import {syncProvider} from '../satellites/ui/sync';
import {useServers} from '../servers/ServersContext';
import {nativeSync} from '../sync/native';
import {isPlainHttp} from '../sync/state';
import {TOUCH_TARGET, tokens, useAccent} from '../theme';
import {nativeCleanup, type CleanupItem, type CleanupList, type CleanupNative, type CleanupResult} from './native';
import {CleanupSetupError, describeRules, disableReport, enableReport} from './setup';

const {palette, radii, space, type} = tokens;

type Props = {
  route: {params?: {satellite?: string; capability?: string}};
  navigation?: {
    navigate: (screen: string, params?: object) => void;
    addListener?: (event: 'focus', callback: () => void) => () => void;
  };
};

/** Why there is no list: the backup is not set up, the server can't say what it holds, or it
 * has no rules for this phone. */
type Blocked = 'backup' | 'held' | 'provider';

const BLOCKED: Record<Blocked, string> = {
  backup: 'Set up the phone backup first: only what is backed up can be freed.',
  held: "This server can't confirm what it holds. Update it to free up space.",
  provider: 'This server has no clean-up for this phone.',
};

const files = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;

/**
 * The app's own clean-up screen (client capability device.media-cleanup): the phone's backed-up
 * photos and videos that the server's media.cleanup provider's rules list, largest first, to
 * tick and delete from this phone. Opened by a document's sync action for that document's own
 * provider. The document supplies nothing of it, and the provider only its rules: the list, the
 * names and the deletion stay in the app, which asks the backup's provider what it holds right
 * before, and Android asks the person.
 */
export function MediaCleanupScreen({route, navigation}: Props) {
  const capability = route.params?.capability ?? 'media.cleanup';
  const satellite = route.params?.satellite;
  const {client} = useAuth();
  const {activeServer} = useServers();
  const {color: accent} = useAccent();
  const inset = useFloatingPlayerInset();
  const native = useMemo(() => nativeCleanup(), []);
  const sync = useMemo(() => nativeSync(), []);
  const serverId = activeServer?.id ?? 'default';
  const origin = activeServer?.baseUrl ?? '';
  const api = useMemo(() => new UiApi(client, serverId), [client, serverId]);

  const [loading, setLoading] = useState(true);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const [provider, setProvider] = useState<CapabilityProvider | null>(null);
  const [heldRoute, setHeldRoute] = useState<string | null>(null);
  const [list, setList] = useState<CleanupList | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<CleanupResult | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const reading = useRef(false);

  const load = useCallback(async () => {
    if (!native || !sync || reading.current) {
      return;
    }
    reading.current = true;
    try {
      const [state, providers, report] = await Promise.all([
        sync.state(serverId),
        api.providers(),
        native.reportState(serverId),
      ]);
      const rules = syncProvider(providers, capability, satellite);
      const backup = syncProvider(providers, 'media.sync');
      const held = backup?.operations?.held ?? null;
      const why: Blocked | null = !rules?.operations?.rules
        ? 'provider'
        : !state.configured
        ? 'backup'
        : !held
        ? 'held'
        : null;
      let found: CleanupList | null = null;
      if (!why && rules) {
        const answer = await api.read(rules.satellite, rules.operations.rules);
        if (!answer || typeof answer !== 'object' || Array.isArray(answer)) {
          throw new CleanupSetupError("This server's clean-up rules can't be read.");
        }
        found = await native.candidates(serverId, answer);
      }
      if (!mounted.current) {
        return;
      }
      setProvider(rules);
      setHeldRoute(held);
      setBlocked(why);
      setList(found);
      setReporting(report.enabled);
      setTicked(new Set());
    } catch (error: any) {
      if (mounted.current) {
        setNotice(error?.message || 'The list could not be read.');
      }
    } finally {
      reading.current = false;
      if (mounted.current) {
        setLoading(false);
      }
    }
  }, [api, capability, native, satellite, serverId, sync]);

  // coming back to the screen (from the backup's, which it sends the person to) reads it again
  useEffect(() => navigation?.addListener?.('focus', () => void load()), [load, navigation]);

  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
      // the pictures made for the rows are not kept
      native?.clearThumbnails().catch(() => {});
    };
  }, [load, native]);

  const limit = native?.maxDelete ?? 0;
  const items = useMemo(() => list?.items ?? [], [list]);
  const tickedBytes = useMemo(
    () => items.reduce((sum, item) => (ticked.has(item.id) ? sum + item.size : sum), 0),
    [items, ticked],
  );

  const toggle = useCallback(
    (id: string) =>
      setTicked(current => {
        const next = new Set(current);
        if (next.has(id)) {
          next.delete(id);
        } else if (next.size < limit) {
          next.add(id);
        }
        return next;
      }),
    [limit],
  );

  const remove = async () => {
    if (!native || !heldRoute || ticked.size === 0) {
      return;
    }
    setBusy(true);
    setNotice(null);
    setResult(null);
    try {
      // in the list's order: the largest first
      const ids = items.filter(item => ticked.has(item.id)).map(item => item.id);
      const done = await native.delete(serverId, ids, heldRoute);
      if (done.cancelled) {
        return;
      }
      setResult(done);
      await load();
    } catch (error: any) {
      setNotice(
        error?.code === 'server'
          ? "The server couldn't be asked. Nothing was deleted."
          : error?.message || 'Something went wrong. Nothing was deleted.',
      );
    } finally {
      if (mounted.current) {
        setBusy(false);
      }
    }
  };

  const report = async (on: boolean) => {
    if (!native) {
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      if (on) {
        if (!provider) {
          throw new CleanupSetupError('This server takes no storage summary.');
        }
        const state = await enableReport({
          client,
          native,
          serverId,
          provider,
          deviceName: sync?.deviceName ?? 'Android phone',
        });
        setReporting(state.enabled);
      } else {
        await disableReport({client, native, serverId});
        setReporting(false);
      }
    } catch (error: any) {
      setNotice(error?.message || 'Something went wrong.');
    } finally {
      if (mounted.current) {
        setBusy(false);
      }
    }
  };

  if (!native || !sync) {
    return (
      <View style={[styles.screen, styles.content]}>
        <Surface>
          <Text style={type.body}>This phone can't free up space from this app.</Text>
        </Surface>
      </View>
    );
  }
  if (loading) {
    return (
      <View style={[styles.screen, styles.center]}>
        <ActivityIndicator color={accent} />
      </View>
    );
  }

  const header = (
    <View style={styles.header}>
      {blocked && (
        <Surface style={styles.card}>
          <Text style={type.body} testID="cleanup-blocked">
            {BLOCKED[blocked]}
          </Text>
          {blocked === 'backup' && (
            <Button
              title="Phone backup"
              onPress={() => navigation?.navigate('MediaSync', {capability: 'media.sync'})}
              testID="cleanup-open-backup"
            />
          )}
        </Surface>
      )}
      {list && (
        <Surface style={styles.card}>
          <Text style={type.title}>{describeRules(list.rules)}</Text>
          <Text style={type.caption}>
            Backed up on this server and still on this phone. Deleting here keeps the server's copy.
          </Text>
          {isPlainHttp(origin) && (
            <Text style={styles.warning} testID="cleanup-http">
              This server is reached over plain HTTP: its answer about what it holds can't be trusted on a network
              you don't control.
            </Text>
          )}
          {list.positions === false && (
            <Text style={styles.warning} testID="cleanup-positions">
              This app isn't allowed to read where your photos and videos were taken, so the server's copies may not
              have it: deleting them here would lose it. Allow it in this app's settings, then back up again.
            </Text>
          )}
          {list.access !== 'full' && (
            <Text style={styles.warning}>
              This app can't see all your photos and videos, so only some are listed. Allow them in Phone backup.
            </Text>
          )}
          {list.count === 0 ? (
            <Text style={type.body} testID="cleanup-empty">
              Nothing to free up under these rules.
            </Text>
          ) : (
            <Text style={type.caption}>
              {list.count > items.length
                ? `Showing the ${items.length} largest of ${files(list.count)}, ${bytes(list.bytes)} in all.`
                : `${files(list.count)}, ${bytes(list.bytes)}.`}
              {items.length > limit ? ` Up to ${limit} at a time.` : ''}
            </Text>
          )}
          {items.length > 0 && native.canDelete && (
            <View style={styles.pills}>
              <Button
                title="Tick all"
                variant="secondary"
                style={styles.pill}
                onPress={() => setTicked(new Set(items.slice(0, limit).map(item => item.id)))}
                disabled={busy}
                testID="cleanup-tick-all"
              />
              <Button
                title="Untick all"
                variant="secondary"
                style={styles.pill}
                onPress={() => setTicked(new Set())}
                disabled={busy || ticked.size === 0}
                testID="cleanup-untick-all"
              />
            </View>
          )}
        </Surface>
      )}
      {result && (
        <Surface style={styles.card} testID="cleanup-result">
          <Text style={type.label}>
            {result.deleted > 0 ? `Freed ${bytes(result.bytes)} (${files(result.deleted)}).` : 'Nothing was deleted.'}
          </Text>
          {result.notHeld > 0 && <Text style={type.caption}>{result.notHeld} skipped: not on the server any more.</Text>}
          {result.changed > 0 && <Text style={type.caption}>{result.changed} skipped: changed since it was backed up.</Text>}
        </Surface>
      )}
      {notice && (
        <Text style={styles.notice} testID="cleanup-notice">
          {notice}
        </Text>
      )}
    </View>
  );

  const footer = (
    <View style={styles.footer}>
      {provider?.operations?.report && blocked !== 'backup' && (
        <Surface style={styles.card}>
          <View style={styles.row}>
            <View style={styles.rowText}>
              <Text style={type.label}>Send a storage summary to the server</Text>
              <Text style={type.caption}>Sizes and folder names, never file names.</Text>
            </View>
            <StarSwitch value={reporting} onValueChange={report} disabled={busy} testID="cleanup-report" />
          </View>
        </Surface>
      )}
      {/* with a list, the bar below stands clear of the floating player instead */}
      {items.length === 0 && <FloatingPlayerSpacer />}
    </View>
  );

  return (
    <View style={styles.screen}>
      <FlatList
        data={items}
        keyExtractor={item => item.id}
        renderItem={({item}) => (
          <Row
            item={item}
            native={native}
            serverId={serverId}
            ticked={ticked.has(item.id)}
            onPress={native.canDelete && !busy ? toggle : undefined}
            accent={accent}
          />
        )}
        ListHeaderComponent={header}
        ListFooterComponent={footer}
        contentContainerStyle={styles.content}
        initialNumToRender={12}
        windowSize={7}
      />
      {list && items.length > 0 && (
        <View style={[styles.bar, {marginBottom: inset}]}>
          {native.canDelete ? (
            <>
              <Text style={styles.barText} testID="cleanup-ticked">
                {ticked.size === 0 ? 'Nothing ticked' : `${ticked.size} ticked, ${bytes(tickedBytes)}`}
              </Text>
              <Button
                title="Delete from this phone"
                variant="danger"
                onPress={remove}
                disabled={busy || ticked.size === 0}
                loading={busy && ticked.size > 0}
                testID="cleanup-delete"
              />
            </>
          ) : (
            <Text style={styles.barText}>Deleting needs Android 11.</Text>
          )}
        </View>
      )}
    </View>
  );
}

/** One row: a small picture, the name, where and when, the size, and its tick. */
const Row = React.memo(function Row({
  item,
  native,
  serverId,
  ticked,
  onPress,
  accent,
}: {
  item: CleanupItem;
  native: CleanupNative;
  serverId: string;
  ticked: boolean;
  onPress?: (id: string) => void;
  accent: string;
}) {
  const [picture, setPicture] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    native
      .thumbnail(serverId, item.id)
      .then(uri => live && setPicture(uri))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [item.id, native, serverId]);

  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={item.name}
      accessibilityState={{checked: ticked, disabled: !onPress}}
      onPress={onPress ? () => onPress(item.id) : undefined}
      disabled={!onPress}
      style={({pressed}) => [styles.item, pressed && styles.pressed]}
      testID="cleanup-item">
      {picture ? (
        <Image source={{uri: picture}} style={styles.picture} />
      ) : (
        <View style={[styles.picture, styles.placeholder]}>
          <Icon name={item.kind === 'video' ? 'film' : 'image'} size={20} color={palette.text3} />
        </View>
      )}
      <View style={styles.rowText}>
        <Text style={type.label} numberOfLines={1}>
          {item.name}
        </Text>
        <Text style={type.caption} numberOfLines={1}>
          {[item.folder, new Date(item.taken * 1000).toLocaleDateString()].filter(Boolean).join(' - ')}
        </Text>
      </View>
      <Text style={type.label}>{bytes(item.size)}</Text>
      {onPress && <Icon name={ticked ? 'check-square' : 'square'} size={22} color={ticked ? accent : palette.text3} />}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  screen: {flex: 1, backgroundColor: palette.bg},
  center: {alignItems: 'center', justifyContent: 'center'},
  content: {padding: space.lg, paddingBottom: space.xxl, gap: space.sm},
  header: {gap: space.md, marginBottom: space.sm},
  footer: {gap: space.md, marginTop: space.md},
  card: {gap: space.md},
  row: {flexDirection: 'row', alignItems: 'center', gap: space.md},
  rowText: {flex: 1, gap: space.xs},
  pills: {flexDirection: 'row', gap: space.sm},
  pill: {flex: 1},
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minHeight: TOUCH_TARGET,
    padding: space.sm,
    borderRadius: radii.card,
    backgroundColor: palette.card,
  },
  pressed: {opacity: 0.7},
  picture: {width: 56, height: 56, borderRadius: radii.control, backgroundColor: palette.control},
  placeholder: {alignItems: 'center', justifyContent: 'center'},
  bar: {
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    backgroundColor: palette.bg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.line,
  },
  barText: {...type.label, textAlign: 'center'},
  warning: {color: palette.warn, fontSize: 13},
  notice: {color: palette.danger, fontSize: 13},
});
