import React, {useEffect, useRef, useState} from 'react';
import {Animated, Easing, StyleSheet, View} from 'react-native';
import {tokens, useAccent} from '../theme';
import {useReducedMotion} from './motion';

const HEIGHT = 4;
const SEGMENT = 0.3;

/**
 * A thin pill-shaped progress track, filled with the accent: `fraction` from 0 to 1, or null
 * while how far it is isn't known, when a short segment travels along it - a still, dimmed track
 * when the system asks for reduced motion. Mission Control draws the same (.ui-transfers-bar).
 */
export function ProgressBar({fraction, label}: {fraction: number | null; label?: string}) {
  const {color: accent} = useAccent();
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const travel = useRef(new Animated.Value(0)).current;
  const unknown = fraction === null;

  useEffect(() => {
    if (!unknown || reduced || !width) {
      travel.stopAnimation();
      return;
    }
    travel.setValue(0);
    const loop = Animated.loop(
      Animated.timing(travel, {toValue: 1, duration: 1400, easing: Easing.inOut(Easing.ease), useNativeDriver: true}),
    );
    loop.start();
    return () => loop.stop();
  }, [unknown, reduced, width, travel]);

  const percent = unknown ? undefined : Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  return (
    <View
      style={styles.track}
      onLayout={event => setWidth(event.nativeEvent.layout.width)}
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={percent === undefined ? undefined : {min: 0, max: 100, now: percent}}>
      {unknown ? (
        reduced ? (
          <View style={[styles.fill, styles.still, {backgroundColor: accent}]} />
        ) : (
          <Animated.View
            style={[
              styles.fill,
              {
                width: width * SEGMENT,
                backgroundColor: accent,
                transform: [{translateX: travel.interpolate({inputRange: [0, 1], outputRange: [-width * SEGMENT, width]})}],
              },
            ]}
          />
        )
      ) : (
        <View style={[styles.fill, {width: `${percent ?? 0}%`, backgroundColor: accent}]} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {height: HEIGHT, borderRadius: HEIGHT / 2, overflow: 'hidden', backgroundColor: tokens.palette.control},
  fill: {position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: HEIGHT / 2},
  still: {width: '100%', opacity: 0.4},
});
