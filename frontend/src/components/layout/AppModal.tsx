import React, { useEffect, useId } from 'react';
import { Modal, Platform, StyleSheet, View } from 'react-native';
import { useAppViewport } from './AppViewport';

export interface AppModalProps {
  visible: boolean;
  transparent?: boolean;
  animationType?: 'none' | 'slide' | 'fade';
  onRequestClose?: () => void;
  children: React.ReactNode;
}

/**
 * Viewport-respecting modal wrapper.
 *
 * Why: React Native Web's built-in `<Modal>` teleports into `document.body` with
 * `position: fixed; inset: 0; width: 100vw; height: 100vh`, causing search pickers,
 * map pin pickers, departure modals, and menus to burst out of Rydr's 9:16 desktop
 * phone frame. On web, `<AppModal>` mounts directly inside `AppViewportFrame`'s
 * in-frame portal host so every overlay strictly respects the app container.
 * On native Android/iOS, it delegates directly to React Native `<Modal>`.
 */
export const AppModal: React.FC<AppModalProps> = ({
  visible,
  transparent = false,
  animationType = 'slide',
  onRequestClose,
  children,
}) => {
  const portalId = useId();
  const { mountPortal, unmountPortal } = useAppViewport();

  useEffect(() => {
    if (Platform.OS !== 'web' || !visible) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onRequestClose?.();
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    }
    return undefined;
  }, [visible, onRequestClose]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    if (visible) {
      mountPortal(
        portalId,
        <View
          style={[styles.webOverlay, !transparent && styles.webSolidFill]}
          accessibilityViewIsModal
        >
          {children}
        </View>
      );
    } else {
      unmountPortal(portalId);
    }
    return () => {
      unmountPortal(portalId);
    };
  }, [visible, transparent, children, portalId, mountPortal, unmountPortal]);

  if (Platform.OS === 'web') {
    return null;
  }

  return (
    <Modal
      visible={visible}
      transparent={transparent}
      animationType={animationType}
      onRequestClose={onRequestClose}
    >
      {children}
    </Modal>
  );
};

const styles = StyleSheet.create({
  webOverlay: {
    flex: 1,
    width: '100%',
    height: '100%',
    position: 'relative',
    overflow: 'hidden',
  },
  webSolidFill: {
    backgroundColor: 'transparent',
  },
});
