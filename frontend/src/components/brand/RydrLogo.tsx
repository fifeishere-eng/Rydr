import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useAppTheme } from '../ThemeProvider';

interface RydrLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showTagline?: boolean;
}

/**
 * Centralized Rydr brand mark & wordmark component.
 * Uses pure React Native vector-like geometric primitives so it renders cleanly across Android, iOS, and Web.
 */
export const RydrLogo: React.FC<RydrLogoProps> = ({ size = 'md', showTagline = false }) => {
  const { theme } = useAppTheme();

  const dim = size === 'sm' ? 32 : size === 'lg' ? 52 : 40;
  const wordSize = size === 'sm' ? 20 : size === 'lg' ? 32 : 24;

  return (
    <View style={styles.row} accessible accessibilityRole="header" accessibilityLabel="Rydr">
      <View
        style={[
          styles.badge,
          {
            width: dim,
            height: dim,
            borderRadius: Math.round(dim * 0.28),
            backgroundColor: '#0B1815',
            borderColor: theme.colors.primary,
          },
        ]}
      >
        <View style={[styles.spine, { height: dim * 0.52, left: dim * 0.28 }]} />
        <View
          style={[
            styles.nodeTop,
            {
              width: dim * 0.18,
              height: dim * 0.18,
              borderRadius: dim * 0.09,
              top: dim * 0.18,
              left: dim * 0.23,
            },
          ]}
        />
        <View
          style={[
            styles.nodeBottom,
            {
              width: dim * 0.18,
              height: dim * 0.18,
              borderRadius: dim * 0.09,
              bottom: dim * 0.18,
              left: dim * 0.23,
            },
          ]}
        />
        <View
          style={[
            styles.nodeRoute,
            {
              width: dim * 0.24,
              height: dim * 0.24,
              borderRadius: dim * 0.12,
              backgroundColor: theme.colors.primary,
              right: dim * 0.18,
              top: dim * 0.26,
            },
          ]}
        />
        <View
          style={[
            styles.nodeDest,
            {
              width: dim * 0.20,
              height: dim * 0.20,
              borderRadius: dim * 0.10,
              backgroundColor: theme.colors.secondary,
              right: dim * 0.18,
              bottom: dim * 0.18,
            },
          ]}
        />
      </View>
      <View style={styles.textWrap}>
        <Text style={[styles.wordmark, { fontSize: wordSize, color: theme.colors.text }]}>
          Rydr
        </Text>
        {showTagline && (
          <Text style={[styles.tagline, { color: theme.colors.textSecondary }]}>
            How Lagos Moves
          </Text>
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  badge: {
    borderWidth: 1.5,
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
  },
  spine: {
    position: 'absolute',
    width: 3,
    backgroundColor: '#FFFFFF',
    borderRadius: 2,
  },
  nodeTop: {
    position: 'absolute',
    backgroundColor: '#FFFFFF',
  },
  nodeBottom: {
    position: 'absolute',
    backgroundColor: '#FFFFFF',
  },
  nodeRoute: {
    position: 'absolute',
  },
  nodeDest: {
    position: 'absolute',
  },
  textWrap: {
    marginLeft: 10,
  },
  wordmark: {
    fontWeight: '800',
    letterSpacing: -0.7,
  },
  tagline: {
    fontSize: 12,
    fontWeight: '500',
    marginTop: 1,
  },
});
