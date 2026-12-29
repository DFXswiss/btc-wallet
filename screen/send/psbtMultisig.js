import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Icon } from 'react-native-elements';
import { useNavigation, useRoute, useTheme } from '@react-navigation/native';
import ReactNativeHapticFeedback from 'react-native-haptic-feedback';

import { BlueButton, BlueSpacing10, BlueSpacing40, BlueText, SafeBlueArea } from '../../BlueComponents';
import navigationStyle from '../../components/navigationStyle';
import loc, { formatBalanceWithoutSuffix } from '../../loc';
import { BitcoinUnit } from '../../models/bitcoinUnits';
import { BlueStorageContext } from '../../blue_modules/storage-context';
import alert from '../../components/Alert';
import Biometric from '../../class/biometrics';
import { majorTomToGroundControl } from '../../blue_modules/notifications';
import { DynamicQRCode } from '../../components/DynamicQRCode';
import { formatTransactionOutput } from '../../helpers/formatTransactionOutput';
import { summarizeMultisigPsbt } from '../../helpers/summarizeMultisigPsbt';
const bitcoin = require('bitcoinjs-lib');
const { extractSimpleSignatureFromPsbt, consumeBip322PendingSession } = require('../../class/bip322');
const currency = require('../../blue_modules/currency');
const BlueElectrum = require('../../blue_modules/BlueElectrum');

// Hex characters of a script shown before "Show full script"; a public key and 80 bytes of data still fit.
const SCRIPT_PREVIEW_LENGTH = 200;

const formatAmount = satoshi =>
  satoshi === undefined ? loc.multisig.unknown_amount : `${currency.satoshiToBTC(satoshi)} ${loc.units[BitcoinUnit.BTC]}`;

const PsbtMultisig = () => {
  const { wallets, fetchAndSaveWalletTransactions } = useContext(BlueStorageContext);
  const navigation = useNavigation();
  const { navigate, setParams } = navigation;
  const { colors } = useTheme();
  const [flatListHeight, setFlatListHeight] = useState(0);
  const [areInputsExpanded, setAreInputsExpanded] = useState(false);
  const [expandedScripts, setExpandedScripts] = useState([]);
  // bip322SessionId is set only by the BIP-322 co-signing hand-off in contexts/wallet.context.tsx, which no
  // reachable code triggers yet. Without it the screen is the plain multisig send flow, unchanged.
  const { walletID, psbtBase64, receivedPSBTBase64, launchedBy, bip322SessionId } = useRoute().params;
  const isBip322 = Boolean(bip322SessionId);
  /** @type MultisigHDWallet */
  const wallet = wallets.find(w => w.getID() === walletID);
  const [psbt, setPsbt] = useState(bitcoin.Psbt.fromBase64(psbtBase64));
  const [hasSigned, setHasSigned] = useState(Boolean(psbt && wallet.hasCosignerSignedPSBT(psbt)));
  const [isSignign, setIsSigning] = useState(false);
  const [isBroadcasting, setIsBroadcasting] = useState(false);
  const isBroadcastingRef = useRef(false);
  const [isBiometricUseCapableAndEnabled, setIsBiometricUseCapableAndEnabled] = useState(false);
  const bip322LeaveAllowedRef = useRef(false);
  const data = new Array(wallet.getM());
  const stylesHook = StyleSheet.create({
    root: {
      backgroundColor: colors.elevated,
    },
    textBtc: {
      color: colors.buttonAlternativeTextColor,
    },
    textBtcUnitValue: {
      color: colors.buttonAlternativeTextColor,
    },
    textFiat: {
      color: colors.alternativeTextColor,
    },
    vaultKeyCircle: {
      backgroundColor: colors.buttonDisabledBackgroundColor,
    },
    vaultKeyText: {
      color: colors.alternativeTextColor,
    },
    feeFiatText: {
      color: colors.alternativeTextColor,
    },
    vaultKeyCircleSuccess: {
      backgroundColor: colors.msSuccessBG,
    },
    vaultKeyTextSigned: {
      color: colors.msSuccessBG,
    },
    vaultOutputLabel: {
      color: colors.receiveText,
    },
  });

  // A BIP-322 PSBT moves no coins, so it has no amounts to show.
  const summary = isBip322 ? undefined : summarizeMultisigPsbt(psbt, wallet);

  const _renderItem = el => {
    if (el.index >= howManySignaturesWeHave) return _renderItemUnsigned(el);
    else return _renderItemSigned(el);
  };

  const _renderItemUnsigned = el => {
    return (
      <View testID="ItemUnsigned">
        <View style={styles.itemUnsignedWrapper}>
          <View style={[styles.vaultKeyCircle, stylesHook.vaultKeyCircle]}>
            <Text style={[styles.vaultKeyText, stylesHook.vaultKeyText]}>{el.index + 1}</Text>
          </View>
          <View style={styles.vaultKeyTextWrapper}>
            <Text style={[styles.vaultKeyText, stylesHook.vaultKeyText]}>
              {loc.formatString(loc.multisig.vault_key, { number: el.index + 1 })}
            </Text>
          </View>
        </View>
      </View>
    );
  };

  const _renderItemSigned = el => {
    return (
      <View style={styles.flexDirectionRow} testID="ItemSigned">
        <View style={[styles.vaultKeyCircleSuccess, stylesHook.vaultKeyCircleSuccess]}>
          <Icon size={24} name="check" type="ionicons" color={colors.msSuccessCheck} />
        </View>
        <View style={styles.vaultKeyTextSignedWrapper}>
          <Text style={[styles.vaultKeyTextSigned, stylesHook.vaultKeyTextSigned]}>
            {loc.formatString(loc.multisig.vault_key, { number: el.index + 1 })}
          </Text>
        </View>
      </View>
    );
  };

  useEffect(() => {
    if (receivedPSBTBase64) {
      _combinePSBT();
      setParams({ receivedPSBTBase64: undefined });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receivedPSBTBase64]);

  useEffect(() => {
    Biometric.isBiometricUseCapableAndEnabled().then(setIsBiometricUseCapableAndEnabled);
  }, []);

  useEffect(() => {
    if (!isBip322) return undefined;
    navigation.setOptions({ title: loc.multisig.bip322_login_header });
    const unsubscribe = navigation.addListener('beforeRemove', e => {
      if (bip322LeaveAllowedRef.current) return;
      e.preventDefault();
      Alert.alert(
        loc.multisig.bip322_cancel_title,
        loc.multisig.bip322_cancel_message,
        [
          { text: loc.multisig.bip322_cancel_stay, style: 'cancel', onPress: () => {} },
          {
            text: loc.multisig.bip322_cancel_confirm,
            style: 'destructive',
            onPress: () => {
              // The dispatched removal fires beforeRemove again; let it pass instead of asking a second time.
              bip322LeaveAllowedRef.current = true;
              navigation.dispatch(e.data.action);
            },
          },
        ],
        { cancelable: false },
      );
    });
    return () => {
      unsubscribe();
      // Leaving the screen without a signature rejects the pending request; a resolved one is gone already.
      const session = consumeBip322PendingSession(bip322SessionId);
      if (session) session.reject(new Error('User cancelled BIP-322 signing'));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isBip322]);

  const _combinePSBT = () => {
    try {
      const receivedPSBT = bitcoin.Psbt.fromBase64(receivedPSBTBase64);
      const newPsbt = psbt.combine(receivedPSBT);
      setPsbt(newPsbt);
    } catch (error) {
      alert(error);
    }
  };

  const onSign = async () => {
    try {
      setIsSigning(true);
      setHasSigned(true);
      await new Promise(resolve => setTimeout(resolve, 100));
      wallet.cosignPsbt(psbt);
    } catch (_) {}
    setIsSigning(false);
  };

  const broadcast = async transaction => {
    await BlueElectrum.ping();
    await BlueElectrum.waitTillConnected();

    if (isBiometricUseCapableAndEnabled) {
      if (!(await Biometric.unlockWithBiometrics())) {
        return false;
      }
    }

    const result = await wallet.broadcastTx(transaction);
    if (!result) {
      throw new Error(loc.errors.broadcast);
    }

    return result;
  };

  const send = async tx => {
    const didBroadcast = await broadcast(tx);
    if (!didBroadcast) {
      return;
    }
    const txid = bitcoin.Transaction.fromHex(tx).getId();
    majorTomToGroundControl([], [], [txid]);
    ReactNativeHapticFeedback.trigger('notificationSuccess', { ignoreAndroidSystemSettings: false });
    const amount = formatBalanceWithoutSuffix(summary.sent, BitcoinUnit.BTC, false);
    navigate('Success', {
      fee: summary.fee, // the success screen shows no fee when it is undefined
      amount,
    });
    await new Promise(resolve => setTimeout(resolve, 3000)); // sleep to make sure network propagates
    fetchAndSaveWalletTransactions(walletID);
  };

  const onConfirm = async () => {
    if (isBroadcastingRef.current) return;
    isBroadcastingRef.current = true;
    setIsBroadcasting(true);
    if (isBip322) {
      // BIP-322 mode: hand the simple signature to the pending request, never broadcast. The ref stays set
      // after success, so a second tap cannot resolve twice while the screen closes.
      try {
        const signature = extractSimpleSignatureFromPsbt(psbt);
        const session = consumeBip322PendingSession(bip322SessionId);
        if (session) session.resolve(signature);
        bip322LeaveAllowedRef.current = true;
        setIsBroadcasting(false);
        navigation.goBack();
      } catch (error) {
        isBroadcastingRef.current = false;
        setIsBroadcasting(false);
        alert(error);
      }
      return;
    }

    try {
      try {
        psbt.finalizeAllInputs();
      } catch (_) {} // ignore if it is already finalized

      if (launchedBy) {
        // we must navigate back to the screen who requested psbt (instead of broadcasting it ourselves)
        // most likely for LN channel opening
        navigate(launchedBy, { psbt });
        return;
      }

      const tx = psbt.extractTransaction().toHex();
      await send(tx);
    } catch (error) {
      alert(error);
    } finally {
      isBroadcastingRef.current = false;
      setIsBroadcasting(false);
    }
  };

  const howManySignaturesWeHave = wallet.calculateHowManySignaturesWeHaveFromPsbt(psbt);
  const isConfirmEnabled = () => {
    return howManySignaturesWeHave >= wallet.getM();
  };

  const renderSummaryRow = (label, satoshi, testID) => (
    <View style={styles.summaryRow}>
      <Text style={[styles.summaryText, stylesHook.textFiat]}>{label}</Text>
      <Text testID={testID} style={[styles.summaryText, stylesHook.textBtc]}>
        {formatAmount(satoshi)}
      </Text>
    </View>
  );

  const renderSummary = () => (
    <View style={styles.summary}>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityState={{ expanded: areInputsExpanded }}
        onPress={() => setAreInputsExpanded(!areInputsExpanded)}
        testID="PsbtMultisigInputs"
      >
        <View style={styles.summaryRow}>
          <View style={styles.summaryLabel}>
            <Text style={[styles.summaryText, stylesHook.textFiat]}>
              {loc.formatString(loc.multisig.inputs, { number: summary.inputs.length })}
            </Text>
            <Icon name={areInputsExpanded ? 'expand-less' : 'expand-more'} type="material" size={20} color={colors.alternativeTextColor} />
          </View>
          <Text testID="PsbtMultisigInputTotal" style={[styles.summaryText, stylesHook.textBtc]}>
            {formatAmount(summary.inputTotal)}
          </Text>
        </View>
      </TouchableOpacity>
      {areInputsExpanded &&
        summary.inputs.map(({ outpoint, value }, index) => (
          <View style={styles.input} key={index} testID="PsbtMultisigInput">
            <Text style={[styles.inputText, stylesHook.textFiat]} selectable>
              {outpoint}
            </Text>
            <Text style={[styles.inputText, stylesHook.textBtc]}>{formatAmount(value)}</Text>
          </View>
        ))}
      {renderSummaryRow(loc.multisig.sent, summary.sent, 'PsbtMultisigSent')}
      {renderSummaryRow(loc.multisig.back_to_vault, summary.backToVault, 'PsbtMultisigBackToVault')}
      {renderSummaryRow(loc.send.create_fee, summary.fee, 'PsbtMultisigFee')}
    </View>
  );

  const renderScript = (hex, index) => {
    if (hex.length <= SCRIPT_PREVIEW_LENGTH || expandedScripts.includes(index)) return hex;
    return `${hex.slice(0, SCRIPT_PREVIEW_LENGTH / 2)} … ${hex.slice(-SCRIPT_PREVIEW_LENGTH / 2)}`;
  };

  const renderOutput = (output, index) => {
    const { label, text } = formatTransactionOutput(output);
    const isScriptShortened = !output.address && renderScript(text, index) !== text;
    return (
      <View style={styles.output} key={index} testID={output.isVault ? 'PsbtMultisigVaultOutput' : 'PsbtMultisigOutput'}>
        {output.isVault && <Text style={[styles.outputLabel, stylesHook.vaultOutputLabel]}>{loc.multisig.back_to_vault}</Text>}
        {label && <Text style={[styles.outputLabel, stylesHook.textBtc]}>{label}</Text>}
        {output.address ? (
          <Text style={[styles.outputText, stylesHook.textFiat]} selectable>
            <Text style={stylesHook.textBtc}>{text.slice(0, 5)}</Text>
            {text.slice(5, -5)}
            <Text style={stylesHook.textBtc}>{text.slice(-5)}</Text>
          </Text>
        ) : (
          <Text style={[styles.outputText, stylesHook.textFiat]} selectable>
            {renderScript(text, index)}
          </Text>
        )}
        {isScriptShortened && (
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => setExpandedScripts([...expandedScripts, index])}
            testID="PsbtMultisigShowFullScript"
          >
            <Text style={[styles.outputText, styles.showFullScript, stylesHook.textBtc]}>
              {loc.formatString(loc.multisig.show_full_script, { number: text.length / 2 })}
            </Text>
          </TouchableOpacity>
        )}
        <Text style={[styles.outputText, stylesHook.textBtc]}>{formatAmount(output.value)}</Text>
      </View>
    );
  };

  // Outputs to others first, then the ones that go back to the vault.
  const renderOutputs = () => (
    <>
      {summary.outputs.map((output, index) => !output.isVault && renderOutput(output, index))}
      {summary.outputs.map((output, index) => output.isVault && renderOutput(output, index))}
    </>
  );

  const header = isBip322 ? (
    <View style={stylesHook.root}>
      <View style={styles.bip322IconWrapper}>
        <View style={[styles.bip322IconCircle, { backgroundColor: colors.msSuccessBG }]}>
          <Icon name="vpn-key" type="material" color={colors.msSuccessCheck} size={32} />
        </View>
      </View>
      <View style={styles.containerText}>
        <BlueText style={[styles.bip322Title, stylesHook.textBtc]}>{loc.multisig.bip322_login_title}</BlueText>
      </View>
      <View style={styles.containerText}>
        <BlueText style={[styles.bip322Subtitle, stylesHook.textFiat]}>{loc.multisig.bip322_login_subtitle}</BlueText>
      </View>
    </View>
  ) : (
    <View style={stylesHook.root}>
      <View style={styles.containerText}>
        <BlueText style={[styles.textBtc, stylesHook.textBtc]}>{currency.satoshiToBTC(summary.sent)}</BlueText>
        <View style={styles.textBtcUnit}>
          <BlueText style={[styles.textBtcUnitValue, stylesHook.textBtcUnitValue]}> {BitcoinUnit.BTC}</BlueText>
        </View>
      </View>
      <View style={styles.containerText}>
        <BlueText style={[styles.textFiat, stylesHook.textFiat]}>{currency.satoshiToLocalCurrency(summary.sent)}</BlueText>
      </View>
      {renderSummary()}
      {renderOutputs()}
    </View>
  );

  const onLayout = e => {
    setFlatListHeight(e.nativeEvent.layout.height);
  };

  const isTxSigned = useMemo(() => psbt && wallet.hasCosignerSignedPSBT(psbt), [isSignign, hasSigned, psbt]);
  const canSignThisPsbt = useMemo(() => psbt && wallet.canSignThisPsbt(psbt), [psbt]);

  return (
    <SafeBlueArea style={stylesHook.root}>
      <View style={styles.container}>
        <View style={styles.mstopcontainer}>
          <View style={styles.mscontainer}>
            <View style={[styles.msleft, { height: flatListHeight - 120 }]} />
          </View>
          <View style={styles.msright}>
            <View style={styles.listContainer}>
              <FlatList
                style={styles.list}
                data={data}
                onLayout={onLayout}
                renderItem={_renderItem}
                keyExtractor={(_item, index) => `${index}`}
                ListHeaderComponent={header}
              />
            </View>
          </View>
        </View>
        {!isBip322 && (
          <View style={styles.bottomWrapper}>
            <View style={styles.bottomFeesWrapper}>
              {summary.fee === undefined ? (
                <BlueText style={stylesHook.feeFiatText}>{loc.multisig.fee_unknown}</BlueText>
              ) : (
                <>
                  <BlueText style={stylesHook.feeFiatText}>
                    {loc.formatString(loc.multisig.fee, { number: currency.satoshiToLocalCurrency(summary.fee) })} -{' '}
                  </BlueText>
                  <BlueText>{loc.formatString(loc.multisig.fee_btc, { number: currency.satoshiToBTC(summary.fee) })}</BlueText>
                </>
              )}
            </View>
          </View>
        )}
      </View>
      {canSignThisPsbt && (
        <Text testID="PsbtMultisigHex" style={styles.hidden}>
          {psbt.toHex()}
        </Text>
      )}
      {!canSignThisPsbt ? (
        <View style={styles.marginNotPartOfMultisig}>
          <BlueText style={styles.marginNotPartOfMultisigText}>{loc.multisig.not_part_of_multisig}</BlueText>
        </View>
      ) : isTxSigned ? (
        <>
          <BlueSpacing10 />
          <DynamicQRCode value={psbt.toHex()} />
          <BlueSpacing40 />
        </>
      ) : (
        <View style={styles.marginConfirmButton}>
          <BlueButton
            disabled={hasSigned || isConfirmEnabled()}
            title="Sign"
            isLoading={isSignign}
            onPress={onSign}
            testID="PsbtMultisigSignButton"
          />
          <BlueSpacing10 />
          <BlueButton
            disabled={!isConfirmEnabled()}
            isLoading={isBroadcasting}
            title={isBip322 ? loc.multisig.confirm : loc.send.confirm_sendNow}
            onPress={onConfirm}
            testID="PsbtMultisigConfirmButton"
          />
        </View>
      )}
    </SafeBlueArea>
  );
};

const styles = StyleSheet.create({
  // Holds the current PSBT for end-to-end tests; not shown.
  hidden: {
    width: 0,
    height: 0,
  },
  mstopcontainer: {
    flex: 1,
    flexDirection: 'row',
  },
  mscontainer: {
    flex: 10,
  },
  msleft: {
    width: 1,
    borderStyle: 'dashed',
    borderWidth: 0.8,
    borderColor: '#c4c4c4',
    marginLeft: 40,
    marginTop: 130,
  },
  msright: {
    flex: 90,
    marginLeft: '-11%',
  },
  container: {
    flexDirection: 'column',
    paddingTop: 18,
    flex: 1,
  },
  containerText: {
    flexDirection: 'row',
    justifyContent: 'center',
  },
  bip322IconWrapper: {
    alignItems: 'center',
    marginBottom: 16,
  },
  bip322IconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    justifyContent: 'center',
    alignItems: 'center',
  },
  bip322Title: {
    fontWeight: 'bold',
    fontSize: 24,
    textAlign: 'center',
  },
  bip322Subtitle: {
    fontSize: 15,
    textAlign: 'center',
    marginTop: 4,
    marginBottom: 22,
    paddingHorizontal: 24,
  },
  // Bounded by the space above the fee, so that a long list scrolls instead of running into the buttons.
  listContainer: {
    flex: 1,
    padding: 20,
  },
  list: {
    flexGrow: 0,
  },
  summary: {
    paddingHorizontal: 16,
    marginBottom: 12,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  summaryLabel: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  summaryText: {
    fontSize: 14,
  },
  input: {
    paddingLeft: 16,
    paddingBottom: 8,
  },
  inputText: {
    fontSize: 12,
  },
  output: {
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  outputLabel: {
    fontSize: 14,
    fontWeight: 'bold',
    textAlign: 'center',
  },
  outputText: {
    fontSize: 14,
    textAlign: 'center',
  },
  showFullScript: {
    textDecorationLine: 'underline',
    paddingVertical: 8,
  },
  textFiat: {
    fontSize: 16,
    fontWeight: '500',
    marginBottom: 22,
  },
  textBtc: {
    fontWeight: 'bold',
    fontSize: 30,
  },
  vaultKeyText: { fontSize: 18, fontWeight: 'bold' },
  vaultKeyTextWrapper: { justifyContent: 'center', alignItems: 'center', paddingLeft: 16 },
  vaultKeyCircle: {
    width: 42,
    height: 42,
    borderRadius: 25,
    justifyContent: 'center',
    alignItems: 'center',
  },
  vaultKeyCircleSuccess: {
    width: 42,
    height: 42,
    borderRadius: 25,
    justifyContent: 'center',
    alignItems: 'center',
  },
  itemUnsignedWrapper: { flexDirection: 'row', paddingTop: 16 },
  vaultKeyTextSigned: { fontSize: 18, fontWeight: 'bold' },
  vaultKeyTextSignedWrapper: { justifyContent: 'center', alignItems: 'center', paddingLeft: 16 },
  flexDirectionRow: { flexDirection: 'row', paddingVertical: 12 },
  textBtcUnit: { justifyContent: 'flex-end' },
  bottomFeesWrapper: { justifyContent: 'center', alignItems: 'center', flexDirection: 'row' },
  marginConfirmButton: { marginTop: 16, marginHorizontal: 32, marginBottom: 48 },
  marginNotPartOfMultisig: { marginTop: 22, marginHorizontal: 32, marginBottom: 30, borderTopWidth: 1, borderTopColor: '#c4c4c4' },
  marginNotPartOfMultisigText: { fontSize: 18, fontWeight: 'bold', textAlign: 'center', paddingTop: 16 },
});

PsbtMultisig.navigationOptions = navigationStyle({ closeButton: true }, opts => ({ ...opts, title: loc.multisig.header }));

export default PsbtMultisig;
