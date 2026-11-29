import AsyncStorage from '@react-native-async-storage/async-storage';
import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {Linking, Pressable, StyleSheet, Text, View} from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import {appBuildInfo, parseEngineBuild} from '../platform/buildInfo';
import {assess, parseUpdates, UpdatesReport} from '../platform/updates';
import {TOUCH_TARGET, tokens, useAccent} from '../theme';

const {palette, radii, space, type} = tokens;

const DISMISSED_KEY = 'starcore_update_notice_dismissed';

/** What an app compares: its own build, the connected server's, the latest release. Built from
 * `/api/status` (its "build" and "updates"); anything an older server leaves out is simply not
 * compared. */
export function assessStatus(body: any, app = appBuildInfo()) {
  const engine = parseEngineBuild(body?.build);
  const updates = parseUpdates(body?.updates);
  const result = assess({
    app: app.version === 'unknown' ? null : {version: app.version, build: app.buildNumber},
    engine: engine ? {version: engine.version, build: engine.build} : null,
    latest: updates?.latest ?? null,
  });
  return {engine, updates, result};
}

/** The link a reminder opens: the APK itself when the release has one, else its page. */
export function downloadTarget(updates: UpdatesReport | null): string | null {
  return updates?.latest ? updates.latest.apkUrl ?? updates.latest.url : null;
}

/** One discreet, dismissible reminder when the app or the server is behind. It comes back only
 * when something else falls behind (a different signature). Being ahead is never shown here. */
export function UpdateNotice({status}: {status: any}) {
  const {color: accent} = useAccent();
  const {updates, result} = useMemo(() => assessStatus(status), [status]);
  const [dismissed, setDismissed] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    AsyncStorage.getItem(DISMISSED_KEY)
      .then(value => live && setDismissed(value))
      .catch(() => live && setDismissed(null));
    return () => {
      live = false;
    };
  }, []);

  const dismiss = useCallback(() => {
    setDismissed(result.signature);
    AsyncStorage.setItem(DISMISSED_KEY, result.signature).catch(() => undefined);
  }, [result.signature]);

  const target = downloadTarget(updates);
  if (!result.behind.length || dismissed === undefined || dismissed === result.signature) {
    return null;
  }
  return (
    <View style={styles.notice} testID="update-notice">
      <Icon name="download" size={18} color={palette.textIcon} />
      <View style={styles.body}>
        <Text style={type.label}>{result.behind.map(item => item.text).join(' ')}</Text>
        {target ? (
          <Pressable
            onPress={() => Linking.openURL(target).catch(() => undefined)}
            accessibilityRole="link"
            testID="update-notice-link"
            style={styles.link}>
            <Text style={[type.label, {color: accent}]}>{updates?.latest?.apkUrl ? 'Download the latest APK' : 'Open the latest release'}</Text>
          </Pressable>
        ) : null}
      </View>
      <Pressable
        onPress={dismiss}
        accessibilityRole="button"
        accessibilityLabel="Dismiss"
        testID="update-notice-dismiss"
        style={({pressed}) => [styles.close, pressed && styles.pressed]}>
        <Icon name="x" size={18} color={palette.textIcon} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingLeft: space.lg,
    borderRadius: radii.card,
    backgroundColor: palette.card,
  },
  body: {flex: 1, gap: space.xs, paddingVertical: space.md},
  link: {minHeight: TOUCH_TARGET, justifyContent: 'center', alignSelf: 'flex-start'},
  close: {width: TOUCH_TARGET, height: TOUCH_TARGET, alignItems: 'center', justifyContent: 'center'},
  pressed: {opacity: 0.8},
});
