import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import loc from '../loc';

/** Shown on a lightning.space wallet: the service was discontinued and the wallet can be deleted. */
const RetiredLdsNotice = () => (
  <View style={styles.container} testID="RetiredLdsNotice">
    <Text style={styles.text}>{loc.wallets.lds_retired_notice}</Text>
  </View>
);

export default RetiredLdsNotice;

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#FFF389',
    borderRadius: 8,
    marginHorizontal: 16,
    marginVertical: 8,
    padding: 12,
  },
  text: {
    color: '#0A345A',
    fontSize: 14,
    fontWeight: '500',
  },
});
