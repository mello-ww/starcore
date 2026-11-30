import React, {forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {Animated, StyleSheet, Text, View} from 'react-native';
import {tokens, useAccent} from '../../theme';
import {useReducedMotion} from '../../components/motion';
import {barMarks, stopAt, thumbFraction, type Stop} from './timeline';

const {palette, space, type} = tokens;

// shown on scroll and while held, gone this long after; a drag held still this long settles
const HIDE_MS = 1500;
const STILL_MS = 250;
const THUMB = 36;

/**
 * A media-grid's timeline bar (UI contract 1.2, change 20): every stop takes the same share of a
 * track along the list's right edge, the thumb sits on the stop of the item at the top (`index`,
 * -1 leaves it where it is). Dragging it calls `onSeek(stop, false)` as the stop under the finger
 * changes, and `onSeek(stop, true)` on release or after holding still; a screen reader adjusts it
 * a stop at a time. It shows on `reveal()` (the list scrolled) and while held, and leaves 1.5 s
 * later; it ends `bottomInset` above the bottom (the floating player).
 */
export interface TimelineBarHandle {
  reveal: () => void;
}

export const TimelineBar = forwardRef<TimelineBarHandle, {
  stops: Stop[];
  index: number;
  onSeek: (index: number, final: boolean) => void;
  bottomInset?: number;
}>(function TimelineBar({stops, index, onSeek, bottomInset = 0}, ref) {
  const {color: accent} = useAccent();
  const reduced = useReducedMotion();
  const [height, setHeight] = useState(0);
  const [shown, setShown] = useState(false);
  const [dragged, setDragged] = useState<number | null>(null);
  const [current, setCurrent] = useState(Math.max(0, index));
  const drag = useRef<{at: number; settled: number | null} | null>(null);
  const still = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hide = useRef<ReturnType<typeof setTimeout> | null>(null);
  const opacity = useRef(new Animated.Value(0)).current;
  const seekRef = useRef(onSeek);
  seekRef.current = onSeek;
  const count = stops.length;

  // the grid moves the thumb, except while the person holds it
  useEffect(() => {
    if (index >= 0 && index < count && drag.current === null) {
      setCurrent(index);
    }
  }, [index, count]);

  const reveal = useCallback(() => {
    setShown(true);
    if (hide.current) {
      clearTimeout(hide.current);
    }
    hide.current = setTimeout(() => {
      hide.current = null;
      if (drag.current === null) {
        setShown(false);
      }
    }, HIDE_MS);
  }, []);

  useImperativeHandle(ref, () => ({reveal}), [reveal]);

  useEffect(() => {
    if (reduced) {
      opacity.setValue(shown ? 1 : 0);
      return;
    }
    const animation = Animated.timing(opacity, {toValue: shown ? 1 : 0, duration: 200, useNativeDriver: true});
    animation.start();
    return () => animation.stop();
  }, [shown, reduced, opacity]);

  useEffect(
    () => () => {
      if (still.current) clearTimeout(still.current);
      if (hide.current) clearTimeout(hide.current);
    },
    [],
  );

  const stopUnder = (y: number) => stopAt(count, height > 0 ? y / height : 0);

  const settle = () => {
    if (still.current) {
      clearTimeout(still.current);
      still.current = null;
    }
    const held = drag.current;
    if (held && held.settled !== held.at) {
      held.settled = held.at;
      seekRef.current(held.at, true);
    }
  };

  const holdStill = () => {
    if (still.current) {
      clearTimeout(still.current);
    }
    still.current = setTimeout(settle, STILL_MS);
  };

  const seek = (at: number) => {
    drag.current = {at, settled: null};
    setDragged(at);
    setCurrent(at);
    seekRef.current(at, false);
  };

  const release = () => {
    settle();
    drag.current = null;
    setDragged(null);
    reveal();
  };

  if (count < 2) {
    return null;
  }

  const thumbTop = height > 0 ? thumbFraction(count, current) * height : 0;
  const marks = dragged !== null && height > 0 ? barMarks(stops, height) : [];
  return (
    <Animated.View
      pointerEvents={shown || dragged !== null ? 'box-none' : 'none'}
      style={[styles.holder, {bottom: bottomInset, opacity}]}>
      <View
        testID="timeline-bar"
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Timeline"
        accessibilityValue={{min: 0, max: count - 1, now: current, text: stops[current]?.label}}
        accessibilityActions={[{name: 'increment'}, {name: 'decrement'}]}
        onAccessibilityAction={event => {
          const step = event.nativeEvent.actionName === 'increment' ? 1 : event.nativeEvent.actionName === 'decrement' ? -1 : 0;
          const next = current + step;
          if (step && next >= 0 && next < count) {
            setCurrent(next);
            reveal();
            seekRef.current(next, true);
          }
        }}
        onLayout={event => setHeight(event.nativeEvent.layout.height)}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={event => {
          setShown(true);
          seek(stopUnder(event.nativeEvent.locationY));
          holdStill();
        }}
        onResponderMove={event => {
          const held = drag.current;
          if (!held) {
            return;
          }
          const at = stopUnder(event.nativeEvent.locationY);
          if (at !== held.at) {
            seek(at);
          }
          holdStill();
        }}
        onResponderRelease={release}
        onResponderTerminate={release}
        style={styles.track}>
        {dragged !== null ? (
          // a layer to the bar's left, wide enough that a label is never squeezed into the bar's width
          <View testID="timeline-labels" pointerEvents="none" style={styles.labels}>
            {marks.map(mark => (
              <Text key={mark.mark} style={[styles.mark, {top: mark.offset}]}>
                {mark.mark}
              </Text>
            ))}
            <View style={[styles.bubble, {top: thumbTop - 16}]}>
              <Text style={styles.bubbleText} numberOfLines={1}>
                {stops[current]?.label}
              </Text>
            </View>
          </View>
        ) : null}
        <View
          pointerEvents="none"
          style={[styles.thumb, {top: thumbTop - THUMB / 2, backgroundColor: dragged !== null ? accent : palette.controlStrong}]}
        />
      </View>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  holder: {position: 'absolute', top: space.sm, right: 0, width: 32},
  track: {flex: 1},
  labels: {position: 'absolute', top: 0, bottom: 0, right: 28, width: 200},
  thumb: {position: 'absolute', right: 6, width: 8, height: THUMB, borderRadius: 999},
  bubble: {
    position: 'absolute',
    right: 0,
    height: 32,
    justifyContent: 'center',
    paddingHorizontal: space.md,
    borderRadius: 999,
    backgroundColor: palette.card,
  },
  bubbleText: {...type.caption, fontWeight: '600', color: palette.text},
  mark: {
    position: 'absolute',
    right: 0,
    paddingHorizontal: space.sm,
    borderRadius: 999,
    overflow: 'hidden',
    backgroundColor: palette.bg,
    fontSize: 11,
    color: palette.text2,
    transform: [{translateY: -8}],
  },
});
