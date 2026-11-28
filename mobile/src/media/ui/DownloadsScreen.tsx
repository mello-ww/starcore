import React, {useEffect, useReducer} from 'react';
import {FlatList, Pressable, StyleSheet, Text, View} from 'react-native';
import {confirmDialog} from '../../components/ConfirmDialog';
import {colors, spacing, typography, useAccentStyles} from '../../theme';
import {useAudioHost} from '../AudioHost';
import {bytes} from '../format';
import {TrackRow} from './TrackRow';
import {FloatingPlayerSpacer} from '../../components/FloatingPlayerInset';

/**
 * The tracks kept on this phone, the app's own screen (UI contract 1.2, change 10): what the
 * sync action opens for audio.library, and the provider's own screens until they go. Jobs and
 * their progress, the kept songs with size and quality, removal, and the listener's download
 * quality, network rule and storage limit (the session's preferences) - nothing of it comes from
 * a document.
 */

export function DownloadsScreen() {
  const accentStyle = useAccentStyles();
  const {downloads, player, preferences} = useAudioHost();
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  useEffect(() => downloads.subscribe(refresh), [downloads]);
  useEffect(() => {
    downloads.ready().then(refresh);
  }, [downloads]);

  const entries = downloads.list();
  const tracks = entries.map(entry => entry.track);
  const limit = (preferences?.cache_limit_mb ?? 2048) * 1024 * 1024;

  return (
    <FlatList
      ListFooterComponent={<FloatingPlayerSpacer />}
      data={entries}
      keyExtractor={entry => entry.track.id}
      contentContainerStyle={styles.content}
      ListHeaderComponent={
        <View style={styles.header}>
          {!downloads.supported && <Text style={styles.warning}>Downloads are only available in the Android app.</Text>}
          <Text style={typography.body}>{entries.length} songs · {bytes(downloads.usedBytes())} of {bytes(limit)}</Text>
          <Text style={typography.caption}>
            {preferences?.download_network === 'any' ? 'Downloads on any network' : 'Downloads on Wi-Fi only'} ·
            quality {preferences?.download_quality ?? 'original'} · oldest unplayed songs are removed past the limit
          </Text>
          {downloads.jobs.map(job => (
            <View key={job.id} style={styles.job}>
              <Text numberOfLines={1} style={[typography.body, styles.jobTitle]}>{job.track.title}</Text>
              <Text style={typography.caption}>
                {job.status === 'failed' ? job.error : job.total ? `${Math.round((job.received / job.total) * 100)}%` : job.status}
              </Text>
              <Pressable onPress={() => downloads.cancel(job.id)} hitSlop={8}><Text style={accentStyle.text}>Cancel</Text></Pressable>
            </View>
          ))}
          {downloads.jobs.some(job => job.status === 'failed') && (
            <Pressable onPress={() => downloads.retryFailed()}><Text style={accentStyle.text}>Retry failed downloads</Text></Pressable>
          )}
          {entries.length > 0 && (
            <View style={styles.actions}>
              <Pressable onPress={() => player.playTracks(tracks, 0, 'library:downloads')}><Text style={accentStyle.text}>Play all</Text></Pressable>
              <Pressable onPress={() => confirmDialog({
                title: 'Remove downloads',
                message: 'Remove every downloaded song from this phone?',
                confirmLabel: 'Remove',
                destructive: true,
              }).then(confirmed => { if (confirmed) { downloads.removeAll(); } })}><Text style={styles.danger}>Remove all</Text></Pressable>
            </View>
          )}
        </View>
      }
      ListEmptyComponent={<Text style={typography.caption}>Download songs, albums or playlists to play them offline.</Text>}
      renderItem={({item, index}) => (
        <TrackRow track={item.track} subtitle={`${bytes(item.size)} · ${item.quality}`}
          onPress={() => player.playTracks(tracks, index, 'library:downloads')}
          onMore={() => downloads.remove(item.track.id)} />
      )}
    />
  );
}

const styles = StyleSheet.create({
  content: {padding: spacing.md, paddingBottom: 120, backgroundColor: colors.void},
  header: {gap: spacing.sm, marginBottom: spacing.md},
  warning: {color: colors.alert},
  job: {flexDirection: 'row', alignItems: 'center', gap: spacing.sm},
  jobTitle: {flex: 1},
  actions: {flexDirection: 'row', gap: spacing.lg},
  danger: {color: colors.alert},
});
