import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useAppTheme } from '../ThemeProvider';

export interface FramePortalEntry {
  id: string;
  node: React.ReactNode;
}

interface AppViewportContextValue {
  isDesktopFrame: boolean;
  frameWidth: number;
  frameHeight: number;
  mountPortal: (id: string, node: React.ReactNode) => void;
  unmountPortal: (id: string) => void;
}

const AppViewportContext = createContext<AppViewportContextValue>({
  isDesktopFrame: false,
  frameWidth: 390,
  frameHeight: 844,
  mountPortal: () => {},
  unmountPortal: () => {},
});

export function useAppViewport(): AppViewportContextValue {
  return useContext(AppViewportContext);
}

/**
 * Computes responsive 9:16 portrait frame dimensions for desktop web browsers while
 * letting mobile browsers (width < 540px) and native iOS/Android use 100% of the viewport.
 */
export function computeDesktopFrameMetrics(
  windowWidth: number,
  windowHeight: number,
  platformOS: string = Platform.OS
): {
  isDesktopFrame: boolean;
  frameWidth: number;
  frameHeight: number;
} {
  if (platformOS !== 'web') {
    return { isDesktopFrame: false, frameWidth: windowWidth, frameHeight: windowHeight };
  }

  // Mobile / narrow browser viewports use the full available screen
  if (windowWidth < 540 || windowHeight < 520) {
    return { isDesktopFrame: false, frameWidth: windowWidth, frameHeight: windowHeight };
  }

  const verticalMargin = windowHeight >= 760 ? 32 : 16;
  const horizontalMargin = 32;
  const maxAvailHeight = Math.max(500, windowHeight - verticalMargin);
  const maxAvailWidth = Math.max(320, windowWidth - horizontalMargin);

  // Target true 9:16 portrait phone proportions (capped nicely for tall desktop monitors)
  const targetHeight = Math.min(maxAvailHeight, 844);
  const widthFromAspect = Math.round(targetHeight * (9 / 16));
  const frameWidth = Math.min(Math.max(360, widthFromAspect), 430, maxAvailWidth);
  const frameHeight = Math.min(targetHeight, Math.round(frameWidth * (16 / 9) + 48), maxAvailHeight);

  return {
    isDesktopFrame: true,
    frameWidth,
    frameHeight,
  };
}

interface AppViewportFrameProps {
  children: React.ReactNode;
}

/**
 * Single source-of-truth application viewport container.
 *
 * Guarantees:
 * - On desktop web: keeps ALL screens, search overlays, MapLibre canvases, modals, and bottom
 *   sheets contained strictly inside the centred 9:16 portrait frame.
 * - On mobile web & native iOS/Android: uses the full device viewport cleanly.
 * - Provides an in-frame portal host so `<AppModal>` never escapes to `document.body` on web.
 */
export const AppViewportFrame: React.FC<AppViewportFrameProps> = ({ children }) => {
  const { width, height } = useWindowDimensions();
  const { theme, isDark } = useAppTheme();
  const [portals, setPortals] = useState<FramePortalEntry[]>([]);

  const metrics = useMemo(
    () => computeDesktopFrameMetrics(width, height, Platform.OS),
    [width, height]
  );

  // Prevent browser body scrollbars on web so the centred phone frame stays rock-steady
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    const prevBodyBg = document.body.style.backgroundColor;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    document.body.style.backgroundColor = isDark ? '#070D0B' : '#E7EEEB';
    return () => {
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
      document.body.style.backgroundColor = prevBodyBg;
    };
  }, [isDark]);

  const mountPortal = useCallback((id: string, node: React.ReactNode) => {
    setPortals((prev) => {
      const idx = prev.findIndex((entry) => entry.id === id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { id, node };
        return next;
      }
      return [...prev, { id, node }];
    });
  }, []);

  const unmountPortal = useCallback((id: string) => {
    setPortals((prev) => prev.filter((entry) => entry.id !== id));
  }, []);

  const contextValue = useMemo<AppViewportContextValue>(
    () => ({
      isDesktopFrame: metrics.isDesktopFrame,
      frameWidth: metrics.frameWidth,
      frameHeight: metrics.frameHeight,
      mountPortal,
      unmountPortal,
    }),
    [metrics.isDesktopFrame, metrics.frameWidth, metrics.frameHeight, mountPortal, unmountPortal]
  );

  if (Platform.OS !== 'web') {
    return (
      <AppViewportContext.Provider value={contextValue}>
        <View style={styles.nativeFull}>{children}</View>
      </AppViewportContext.Provider>
    );
  }

  if (!metrics.isDesktopFrame) {
    return (
      <AppViewportContext.Provider value={contextValue}>
        <View style={[styles.webMobileFull, { backgroundColor: theme.colors.background }]}>
          {children}
          {portals.map((entry) => (
            <View
              key={entry.id}
              style={styles.inFramePortalLayer}
              pointerEvents="box-none"
            >
              {entry.node}
            </View>
          ))}
        </View>
      </AppViewportContext.Provider>
    );
  }

  return (
    <AppViewportContext.Provider value={contextValue}>
      <View
        style={[
          styles.desktopStage,
          { backgroundColor: isDark ? '#070D0B' : '#E7EEEB' },
        ]}
      >
        <View
          testID="rydr-desktop-phone-frame"
          style={[
            styles.desktopPhoneFrame,
            {
              width: metrics.frameWidth,
              height: metrics.frameHeight,
              backgroundColor: theme.colors.background,
              borderColor: isDark ? '#22352F' : '#CBD8D3',
            },
          ]}
        >
          {children}
          {portals.map((entry) => (
            <View
              key={entry.id}
              style={styles.inFramePortalLayer}
              pointerEvents="box-none"
            >
              {entry.node}
            </View>
          ))}
        </View>
      </View>
    </AppViewportContext.Provider>
  );
};

const styles = StyleSheet.create({
  nativeFull: {
    flex: 1,
  },
  webMobileFull: {
    flex: 1,
    width: '100%',
    height: '100%',
    position: 'relative',
    overflow: 'hidden',
  },
  desktopStage: {
    flex: 1,
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  desktopPhoneFrame: {
    position: 'relative',
    borderRadius: 34,
    borderWidth: 1,
    overflow: 'hidden',
    // Subtle physical elevation for desktop phone preview
    boxShadow: '0 24px 64px -16px rgba(10, 26, 20, 0.24), 0 4px 16px -4px rgba(10, 26, 20, 0.10)',
  } as any,
  inFramePortalLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 9999,
  },
});
