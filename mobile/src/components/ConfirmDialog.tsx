import React, {useEffect, useState} from 'react';
import {Alert, Modal, StyleSheet, Text, View} from 'react-native';
import {tokens} from '../theme';
import {Button} from './Button';
import {ModalSafeArea} from './ModalSafeArea';

const {palette, radii, space, type} = tokens;

/**
 * The app's own confirmation dialog, in place of the system alert (a light Android dialog with
 * green buttons, outside the visual identity). `confirmDialog` asks and resolves true once the
 * person confirms, false on Cancel, Back or a tap outside. `ConfirmHost`, mounted once at the
 * root, draws it; where no host is mounted the system alert is the fallback, so a screen never
 * waits for a dialog nothing can show.
 */

export interface ConfirmRequest {
  title: string;
  message?: string;
  confirmLabel?: string;
  /** Draws the confirming button as a destructive one. */
  destructive?: boolean;
}

type Pending = ConfirmRequest & {done: (confirmed: boolean) => void};

let host: ((request: Pending | null) => void) | null = null;
let current: Pending | null = null;

export function confirmDialog(request: ConfirmRequest): Promise<boolean> {
  return new Promise(resolve => {
    const done = (confirmed: boolean) => {
      if (current === pending) {
        current = null;
        host?.(null);
      }
      resolve(confirmed);
    };
    const pending: Pending = {...request, done};
    if (!host) {
      const label = request.confirmLabel ?? 'Continue';
      Alert.alert(
        request.title,
        request.message,
        [
          {text: 'Cancel', style: 'cancel', onPress: () => done(false)},
          {text: label, style: request.destructive ? 'destructive' : 'default', onPress: () => done(true)},
        ],
        {cancelable: true, onDismiss: () => done(false)},
      );
      return;
    }
    if (current) {
      current.done(false); // one question at a time: the earlier one is declined
    }
    current = pending;
    host(pending);
  });
}

export function ConfirmHost() {
  const [pending, setPending] = useState<Pending | null>(null);
  useEffect(() => {
    host = setPending;
    return () => {
      if (host === setPending) {
        host = null;
      }
      current?.done(false);
    };
  }, []);
  if (!pending) {
    return null;
  }
  return (
    <Modal transparent animationType="fade" onRequestClose={() => pending.done(false)} statusBarTranslucent>
      <ModalSafeArea>
        <View style={styles.backdrop}>
          <View style={styles.card} testID="confirm-dialog" accessibilityViewIsModal>
            <Text style={type.title}>{pending.title}</Text>
            {pending.message ? <Text style={styles.message}>{pending.message}</Text> : null}
            <View style={styles.actions}>
              <Button title="Cancel" variant="secondary" onPress={() => pending.done(false)} testID="confirm-cancel" style={styles.action} />
              <Button
                title={pending.confirmLabel ?? 'Continue'}
                variant={pending.destructive ? 'danger' : 'primary'}
                onPress={() => pending.done(true)}
                testID="confirm-accept"
                style={styles.action}
              />
            </View>
          </View>
        </View>
      </ModalSafeArea>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {flex: 1, justifyContent: 'center', padding: space.xl, backgroundColor: 'rgba(0,0,0,0.75)'},
  card: {gap: space.md, padding: space.xl, borderRadius: radii.card, backgroundColor: palette.card},
  message: {...type.caption, color: palette.text2},
  actions: {flexDirection: 'row', gap: space.sm, marginTop: space.sm},
  action: {flex: 1, paddingHorizontal: space.md},
});
