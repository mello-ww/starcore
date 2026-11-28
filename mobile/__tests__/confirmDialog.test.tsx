import React from 'react';
import {Alert} from 'react-native';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {ConfirmHost, confirmDialog} from '../src/components/ConfirmDialog';
import {contextLabel} from '../src/media/format';

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: ({children}: {children: React.ReactNode}) => children,
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));

describe('confirmDialog', () => {
  it('falls back to the system alert while no host is mounted', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => buttons?.[1]?.onPress?.());
    await expect(confirmDialog({title: 'Sure?', confirmLabel: 'Yes'})).resolves.toBe(true);
    alert.mockRestore();
  });

  it('asks in its own dialog once the host is mounted, and resolves on the answer', async () => {
    let tree!: ReturnType<typeof ReactTestRenderer.create>;
    await act(async () => {
      tree = ReactTestRenderer.create(<ConfirmHost />);
    });
    let answer!: Promise<boolean>;
    await act(async () => {
      answer = confirmDialog({title: 'Remove "A"?', message: 'Only here.', confirmLabel: 'Remove', destructive: true});
    });
    expect(tree.root.findByProps({testID: 'confirm-dialog'})).toBeTruthy();
    await act(async () => {
      tree.root.findByProps({testID: 'confirm-accept'}).props.onPress();
    });
    await expect(answer).resolves.toBe(true);
    expect(tree.root.findAllByProps({testID: 'confirm-dialog'})).toHaveLength(0);

    let declined!: Promise<boolean>;
    await act(async () => {
      declined = confirmDialog({title: 'Again?'});
    });
    await act(async () => {
      tree.root.findByProps({testID: 'confirm-cancel'}).props.onPress();
    });
    await expect(declined).resolves.toBe(false);
    await act(async () => tree.unmount());
  });
});

describe('contextLabel', () => {
  it('never shows a raw playback context', () => {
    expect(contextLabel(null)).toBe('Now playing');
    expect(contextLabel('album:1128ce', 'Blue Hour')).toBe('Blue Hour');
    expect(contextLabel('album:1128ce')).toBe('Now playing');
    expect(contextLabel('radio:9')).toBe('Radio');
    expect(contextLabel('library:downloads')).toBe('Downloads');
    expect(contextLabel('Road trip')).toBe('Road trip');
  });
});
