import React, {createContext, useContext} from 'react';
import {StyleSheet, View} from 'react-native';

/** One control the app shows in every header's top-right group, beside Developer Mode (the
 * player's now-playing disc today). Headers render <TopBarSlot />; what goes in it is provided once,
 * above the navigation, so no header names a Satellite. */
const SlotContext = createContext<React.ComponentType | null>(null);

export function TopBarSlotProvider({component, children}: {component: React.ComponentType | null; children: React.ReactNode}) {
  return <SlotContext.Provider value={component}>{children}</SlotContext.Provider>;
}

/** The slot itself: as tall as the header buttons beside it, so whatever is in it is centred
 * on the same line as them. `before` is a control the screen adds in front of what the slot
 * holds (a shared interface's transfers button), on the same line. */
export function TopBarSlot({before}: {before?: React.ReactNode} = {}) {
  const Component = useContext(SlotContext);
  if (!Component && !before) {
    return null;
  }
  return (
    <View style={styles.row}>
      {before ? <View style={styles.slot}>{before}</View> : null}
      {Component ? (
        <View style={styles.slot}>
          <Component />
        </View>
      ) : null}
    </View>
  );
}

export const TOP_BAR_CONTROL = 44;

const styles = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'center', gap: 8},
  slot: {height: TOP_BAR_CONTROL, justifyContent: 'center', alignItems: 'center'},
});
