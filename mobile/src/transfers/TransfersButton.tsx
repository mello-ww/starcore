import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import {TOP_BAR_CONTROL} from '../components/TopBarSlot';
import {colors, tokens, useAccent} from '../theme';
import {useTransfers} from './useTransfers';

/**
 * The round button that opens `owner`'s transfers screen (UI contract 1.2, change 19), in the
 * header's top-bar slot: the accent while something is queued or running, with how many.
 */
export function TransfersButton({owner, onPress}: {owner: string; onPress: () => void}) {
  const {color: accent, onColor} = useAccent();
  const {active} = useTransfers(owner);
  const busy = active > 0;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={busy ? `Transfers: ${active} in progress` : 'Transfers'}
      testID="transfers-button"
      hitSlop={4}
      style={({pressed}) => [styles.button, busy ? {backgroundColor: accent} : pressed && styles.pressed]}>
      <Icon name="download" size={20} color={busy ? onColor : colors.textDim} />
      {busy && (
        <View style={styles.badge}>
          <Text style={styles.count}>{active > 99 ? '99+' : active}</Text>
        </View>
      )}
    </Pressable>
  );
}

const SIZE = 40;

const styles = StyleSheet.create({
  button: {
    width: SIZE,
    height: SIZE,
    marginVertical: (TOP_BAR_CONTROL - SIZE) / 2,
    borderRadius: SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {backgroundColor: colors.raised},
  badge: {
    position: 'absolute',
    top: -2,
    right: -2,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: tokens.palette.bg,
    backgroundColor: tokens.palette.text,
    alignItems: 'center',
    justifyContent: 'center',
  },
  count: {color: tokens.palette.bg, fontSize: 10, fontWeight: '700', lineHeight: 12},
});
