import type {NativeStackScreenProps} from '@react-navigation/native-stack';
import React from 'react';
import {FlatList, Pressable, StyleSheet, Text, View} from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import {FloatingPlayerSpacer} from '../components/FloatingPlayerInset';
import {ProgressBar} from '../components/ProgressBar';
import type {SatellitesStackParamList} from '../navigation/MainTabs';
import {colors, TOUCH_TARGET, tokens, useAccent} from '../theme';
import {isFinished, transferFraction, transferLine, transfers, type TransferItem} from './queue';
import {useTransfers} from './useTransfers';

const {palette, radii, space, type} = tokens;

/**
 * The app's own transfers screen (UI contract 1.2, change 19, client capability
 * device.transfers): one Satellite's downloads, shares, opened files and uploads from this phone,
 * what runs and waits first, then the last finished ones, with their progress, Cancel and Retry.
 * Nothing on it comes from a document; Mission Control's sheet shows the same (ui/transfers.js).
 */
export function TransfersScreen({route}: NativeStackScreenProps<SatellitesStackParamList, 'Transfers'>) {
  const owner = route.params?.owner ?? '';
  const {items} = useTransfers(owner);
  const pending = items.filter(item => !isFinished(item));
  const finished = items.filter(isFinished).reverse();
  const ordered = [...pending, ...finished];
  return (
    <FlatList
      data={ordered}
      keyExtractor={item => item.id}
      contentContainerStyle={styles.content}
      renderItem={({item}) => <TransferRow item={item} />}
      ListHeaderComponent={
        pending.length ? <Text style={[type.caption, styles.count]}>{pending.length} in progress</Text> : null
      }
      ListEmptyComponent={<Text style={[type.body, styles.empty]}>Nothing is being downloaded or uploaded here.</Text>}
      ListFooterComponent={
        <>
          {finished.length > 0 && (
            <View style={styles.footer}>
              <Pressable
                onPress={() => transfers.clear(owner)}
                accessibilityRole="button"
                style={({pressed}) => [styles.pill, pressed && styles.pressed]}>
                <Text style={[type.label, styles.pillText]}>Clear finished</Text>
              </Pressable>
            </View>
          )}
          <FloatingPlayerSpacer />
        </>
      }
    />
  );
}

function TransferRow({item}: {item: TransferItem}) {
  const {color: accent, onColor} = useAccent();
  const running = item.status === 'running';
  const waiting = item.status === 'queued';
  const canRetry = item.status === 'failed' || item.status === 'cancelled';
  return (
    <View style={styles.row} accessibilityLabel={`${item.name}, ${transferLine(item)}`}>
      <View style={[styles.glyph, running && {backgroundColor: accent}]}>
        <Icon name={item.direction === 'upload' ? 'upload' : 'download'} size={18} color={running ? onColor : palette.textIcon} />
      </View>
      <View style={styles.text}>
        <Text numberOfLines={1} style={[type.label, styles.name]}>{item.name}</Text>
        <Text numberOfLines={2} style={[type.caption, item.status === 'failed' && styles.failed]}>{transferLine(item)}</Text>
        {(running || waiting) && (
          <View style={styles.bar}>
            <ProgressBar fraction={waiting ? 0 : transferFraction(item)} label={item.name} />
          </View>
        )}
      </View>
      {(running || waiting) && (
        <RowButton icon="x" label={`Cancel ${item.name}`} onPress={() => transfers.cancel(item.id)} />
      )}
      {canRetry && <RowButton icon="rotate-ccw" label={`Retry ${item.name}`} onPress={() => transfers.retry(item.id)} />}
    </View>
  );
}

function RowButton({icon, label, onPress}: {icon: string; label: string; onPress: () => void}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={4}
      style={({pressed}) => [styles.action, pressed && styles.pressed]}>
      <Icon name={icon} size={20} color={colors.textDim} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: {padding: space.lg, gap: space.xs},
  count: {marginBottom: space.sm},
  empty: {marginTop: space.xl, textAlign: 'center'},
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minHeight: 64,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radii.card,
    backgroundColor: palette.card,
  },
  glyph: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: palette.control,
  },
  text: {flex: 1, minWidth: 0},
  name: {marginBottom: 2},
  failed: {color: palette.danger},
  bar: {marginTop: space.sm},
  action: {width: TOUCH_TARGET, height: TOUCH_TARGET, borderRadius: TOUCH_TARGET / 2, alignItems: 'center', justifyContent: 'center'},
  pressed: {backgroundColor: colors.raised},
  footer: {alignItems: 'flex-end', marginTop: space.md},
  pill: {
    minHeight: 40,
    paddingHorizontal: space.lg,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: palette.controlStrong,
  },
  pillText: {color: palette.text, fontSize: 14},
});
