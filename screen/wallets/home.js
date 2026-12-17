import React, { useCallback, useEffect, useState, useContext, useRef, useMemo } from 'react';
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  InteractionManager,
  PixelRatio,
  Platform,
  Image,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  findNodeHandle,
  TouchableOpacity,
  View,
  I18nManager,
  useWindowDimensions,
} from 'react-native';
import { Icon } from 'react-native-elements';
import { useRoute, useNavigation, useTheme, useIsFocused } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as bitcoin from 'bitcoinjs-lib';
import { BlueListItem, SecondButton } from '../../BlueComponents';
import navigationStyle from '../../components/navigationStyle';
import { MultisigHDWallet, WatchOnlyWallet } from '../../class';
import ActionSheet from '../ActionSheet';
import loc, { formatBalance } from '../../loc';
import { FContainer, FButton } from '../../components/FloatButtons';
import { BlueStorageContext } from '../../blue_modules/storage-context';
import BlueClipboard from '../../blue_modules/clipboard';
import TransactionsNavigationHeader from '../../components/TransactionsNavigationHeader';
import PropTypes from 'prop-types';
import DeeplinkSchemaMatch from '../../class/deeplink-schema-match';
import ReactNativeHapticFeedback from 'react-native-haptic-feedback';
import { getLightningWallet, isRetiredLdsWallet } from '../../helpers/lightning-wallet';
import BoltCard from '../../class/boltcard';
import scanqrHelper from '../../helpers/scan-qr';
import DfxServicesButtons from '../../components/DfxServicesButtons';
import { usePrivateText } from '../../hooks/usePrivateText';
import { defaultSparkSourceWallet, useSparkContext } from '../../api/spark/contexts/spark.context';
import { useLightningRecovery } from '../../hooks/lightningRecovery.hook';
import { reportError } from '../../helpers/errors';

const fs = require('../../blue_modules/fs');

const buttonFontSize =
  PixelRatio.roundToNearestPixel(Dimensions.get('window').width / 26) > 22
    ? 22
    : PixelRatio.roundToNearestPixel(Dimensions.get('window').width / 26);

const WalletHome = ({ navigation }) => {
  const { wallets, saveToDisk, setSelectedWallet, revalidateBalancesInterval } = useContext(BlueStorageContext);
  const { isCreating } = useSparkContext();
  const { addLightningWallet } = useLightningRecovery();
  const [isAddingLightning, setIsAddingLightning] = useState(false);
  const walletID = useMemo(() => wallets[0]?.getID(), [wallets]);
  const multisigWallet = useMemo(() => wallets.find(w => w.type === MultisigHDWallet.type), [wallets]);
  const lnWallet = useMemo(() => getLightningWallet(wallets), [wallets]);
  const [, setIsLoading] = useState(false);
  const { name, params } = useRoute();
  const { setParams, navigate } = useNavigation();
  const { colors, scanImage } = useTheme();
  const walletActionButtonsRef = useRef();
  const { width, height } = useWindowDimensions();
  // Keeps the last row above the floating Receive/Scan/Send buttons: FContainer is 6.3% of the screen height
  // (at least 44) and sits 30 (Android 20) above the bottom; 16 more leave a gap.
  const listBottomPadding = Math.max(44, height * 0.063) + (Platform.OS === 'android' ? 20 : 30) + 16;
  const isFocused = useIsFocused();
  const getPrivateText = usePrivateText();
  const insets = useSafeAreaInsets();
  const headerOverlayHeight = insets.top + 44;

  const wallet = useMemo(() => wallets.find(w => w.getID() === walletID), [wallets, walletID]);
  const totalWallet = useMemo(() => {
    const total = new WatchOnlyWallet();
    total.setLabel(loc.wallets.total);
    total.balance = wallets.reduce((prev, curr) => prev + (curr.isDummy ? 0 : curr.getBalance()), 0);
    total.hideBalance = wallet?.hideBalance;
    total.preferredBalanceUnit = wallet?.preferredBalanceUnit;
    return total;
  }, [wallets, wallet]);

  const stylesHook = StyleSheet.create({
    listHeaderText: {
      color: colors.foregroundColor,
    },
    list: {
      backgroundColor: colors.background,
    },
    comingSoon: {
      color: colors.alternativeTextColor,
    },
    backupSeed: {
      backgroundColor: params?.backupWarning ? '#FFF389' : colors.buttonBackgroundColor,
    },
    backupSeedText: {
      marginLeft: 4,
      color: colors.buttonAlternativeTextColor,
      fontWeight: '600',
      fontSize: 14,
    },
  });

  useEffect(() => {
    setIsLoading(true);
    setIsLoading(false);
    if (wallet) setSelectedWallet(wallet.getID());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walletID]);

  useEffect(() => {
    if (isFocused) {
      revalidateBalancesInterval();
    }
  }, [isFocused]);

  useEffect(() => {
    const newWallet = wallets.find(w => w.getID() === walletID);
    if (newWallet && totalWallet) {
      setParams({
        walletID,
        showsBackupSeed: !newWallet.getUserHasBackedUpSeed(),
        backupWarning: totalWallet.getBalance() > 0,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallets, walletID, totalWallet]);

  const importPsbt = base64Psbt => {
    try {
      const psbt = bitcoin.Psbt.fromBase64(base64Psbt); // if it doesnt throw - all good, its valid
      if (Boolean(multisigWallet) && multisigWallet.howManySignaturesCanWeMake() > 0) {
        navigation.navigate('SendDetailsRoot', {
          screen: 'PsbtMultisig',
          params: {
            psbtBase64: psbt.toBase64(),
            walletID: multisigWallet.getID(),
          },
        });
      }
    } catch (_) {}
  };

  const onBarScanned = value => {
    if (!value) return;

    if (BoltCard.isPossiblyBoltcardTapDetails(value)) {
      navigate('TappedCardDetails', { tappedCardDetails: value });
      return;
    }

    if (DeeplinkSchemaMatch.isPossiblyPSBTString(value)) {
      importPsbt(value);
      return;
    }

    if (DeeplinkSchemaMatch.isBothBitcoinAndLightning(value)) {
      const uri = DeeplinkSchemaMatch.isBothBitcoinAndLightning(value);
      const walletSelected = lnWallet || wallet;
      const route = DeeplinkSchemaMatch.isBothBitcoinAndLightningOnWalletSelect(walletSelected, uri);
      ReactNativeHapticFeedback.trigger('impactLight', { ignoreAndroidSystemSettings: false });
      navigate(...route);
      return;
    }

    if (DeeplinkSchemaMatch.isLnUrl(value)) {
      return navigate('SendDetailsRoot', { screen: 'LnurlNavigationForwarder', params: { lnurl: value, walletID } });
    }

    DeeplinkSchemaMatch.navigationRouteFor({ url: value }, completionValue => {
      ReactNativeHapticFeedback.trigger('impactLight', { ignoreAndroidSystemSettings: false });
      navigate(...completionValue);
    });
  };

  const choosePhoto = () => {
    fs.showImagePickerAndReadImage().then(onBarScanned);
  };

  const copyFromClipboard = async () => {
    onBarScanned(await BlueClipboard().getClipboardContent());
  };

  const sendButtonPress = () => {
    return navigate('ScanCodeSendRoot', { screen: 'ScanCodeSend', params: { walletID } });
  };

  const sendButtonLongPress = async () => {
    const isClipboardEmpty = (await BlueClipboard().getClipboardContent()).trim().length === 0;
    if (Platform.OS === 'ios') {
      const options = [loc._.cancel, loc.wallets.list_long_choose, loc.wallets.list_long_scan];
      if (!isClipboardEmpty) {
        options.push(loc.wallets.list_long_clipboard);
      }
      ActionSheet.showActionSheetWithOptions(
        { options, cancelButtonIndex: 0, anchor: findNodeHandle(walletActionButtonsRef.current) },
        buttonIndex => {
          if (buttonIndex === 1) {
            choosePhoto();
          } else if (buttonIndex === 2) {
            navigate('ScanQRCodeRoot', {
              screen: 'ScanQRCode',
              params: {
                launchedBy: name,
                onBarScanned,
                showFileImportButton: false,
              },
            });
          } else if (buttonIndex === 3) {
            copyFromClipboard();
          }
        },
      );
    } else if (Platform.OS === 'android') {
      const buttons = [
        {
          text: loc._.cancel,
          onPress: () => {},
          style: 'cancel',
        },
        {
          text: loc.wallets.list_long_choose,
          onPress: choosePhoto,
        },
        {
          text: loc.wallets.list_long_scan,
          onPress: () =>
            navigate('ScanQRCodeRoot', {
              screen: 'ScanQRCode',
              params: {
                launchedBy: name,
                onBarScanned,
                showFileImportButton: false,
              },
            }),
        },
      ];
      if (!isClipboardEmpty) {
        buttons.push({
          text: loc.wallets.list_long_clipboard,
          onPress: copyFromClipboard,
        });
      }
      ActionSheet.showActionSheetWithOptions({
        title: '',
        message: '',
        buttons,
      });
    }
  };

  const onReceiveButtonPressed = () => {
    if (multisigWallet) return navigate('ReceiveDetailsRoot', { screen: 'ReceiveDetails', params: { walletID: multisigWallet.getID() } });
    if (lnWallet)
      return navigate('ReceiveDetailsRoot', {
        screen: lnWallet.isPosMode ? 'PosReceive' : 'LNDReceive',
        params: { walletID: lnWallet.getID() },
      });
    return navigate('ReceiveDetailsRoot', { screen: 'ReceiveDetails', params: { walletID: wallet.getID() } });
  };

  const onScanButtonPressed = () => {
    scanqrHelper(navigate, name, false).then(d => onBarScanned(d));
  };

  const navigateToAddMultisig = () => {
    navigate('WalletsRoot', {
      screen: 'WalletsAddMultisig',
      params: {
        walletLabel: loc.multisig.default_label,
      },
    });
  };

  const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));

  const onAddLightningPress = useCallback(() => {
    // Adds the Spark wallet in place — no provider screen. AddLightning remains in the navigator for
    // Taproot-asset wallets only.
    async function addLightning() {
      if (isAddingLightning) return;
      setIsAddingLightning(true);
      try {
        await nextFrame();
        await addLightningWallet(defaultSparkSourceWallet(wallets));
      } catch (e) {
        reportError('home: Lightning account check failed', e);
        Alert.alert(loc.wallets.lightning_spark_wallet_label, loc.wallets.lightning_account_check_failed, [
          { text: loc._.cancel, style: 'cancel' },
          { text: loc._.repeat, onPress: () => addLightning() },
        ]);
      } finally {
        setIsAddingLightning(false);
      }
    }
    return addLightning();
  }, [isAddingLightning, addLightningWallet, wallets]);

  const displayWallets = useMemo(() => {
    const tmpWallets = [];

    const multisigWalletItem = wallets.find(w => w.type === MultisigHDWallet.type);
    tmpWallets.push({
      wallet: multisigWalletItem,
      title: 'Bitcoin',
      isActivated: true,
      subtitle: loc.wallets.multi_sig_wallet_label,
      testID: 'MultisigWalletRow',
      walletID: multisigWalletItem?.getID?.(),
      onDummyPress: navigateToAddMultisig,
    });

    const onChainWallet = wallets[0];
    tmpWallets.push({
      wallet: onChainWallet,
      title: 'Bitcoin',
      isActivated: true,
      subtitle: loc.wallets.main_wallet_label,
      testID: 'OnChainWalletRow',
      walletID: onChainWallet?.getID?.(),
    });

    tmpWallets.push({
      wallet: lnWallet,
      title: 'Bitcoin',
      isActivated: true,
      subtitle: loc.wallets.lightning_spark_wallet_label,
      testID: 'LightningWalletRow',
      walletID: lnWallet?.getID?.(),
      onDummyPress: onAddLightningPress,
      isCreatingLightning: (isCreating || isAddingLightning) && !lnWallet,
    });

    // lightning.space wallets are never the Lightning wallet; each keeps a row of its own that says the service
    // was discontinued and opens its details, where it can be deleted.
    for (const retiredWallet of wallets.filter(isRetiredLdsWallet)) {
      tmpWallets.push({
        wallet: retiredWallet,
        title: 'Bitcoin',
        subtitle: loc.wallets.lds_retired_label,
        testID: 'RetiredLdsWalletRow',
        walletID: retiredWallet.getID(),
        onPress: () => navigate('WalletsRoot', { screen: 'WalletDetails', params: { walletID: retiredWallet.getID() } }),
      });
    }

    return tmpWallets;
  }, [wallets, isCreating, isAddingLightning, onAddLightningPress, lnWallet, navigate]);

  return (
    <View style={styles.flex}>
      <StatusBar barStyle="light-content" backgroundColor="transparent" translucent animated />
      <TransactionsNavigationHeader
        navigation={navigation}
        wallet={totalWallet}
        width={width}
        headerOverlayHeight={headerOverlayHeight}
        showRBFWarning={!!wallet && !wallet.allowRBF()}
        onWalletChange={total =>
          InteractionManager.runAfterInteractions(async () => {
            wallets.forEach(w => {
              w.preferredBalanceUnit = total.preferredBalanceUnit;
              w.hideBalance = total.hideBalance;
            });
            await saveToDisk();
          })
        }
      />
      {Platform.OS === 'android' && (
        <View style={[styles.navHeader, { top: insets.top }]}>
          {params?.showsBackupSeed ? (
            <TouchableOpacity
              accessibilityRole="button"
              testID="backupSeed"
              style={[styles.backupSeedButton, stylesHook.backupSeed]}
              onPress={() => navigate('BackupSeedRoot', { screenName: 'BackupExplanation' })}
            >
              <View style={styles.backupSeedContainer}>
                {params?.backupWarning && <Icon name="warning-outline" type="ionicon" size={18} color="#FFFFFF" />}
                <Text style={stylesHook.backupSeedText}>
                  {params?.backupWarning ? loc.wallets.backupSeedWarning : loc.wallets.backupSeed}
                </Text>
              </View>
            </TouchableOpacity>
          ) : (
            <View />
          )}
          <TouchableOpacity accessibilityRole="button" testID="Settings" style={styles.walletDetails} onPress={() => navigate('Settings')}>
            <Icon name="more-horiz" type="material" size={22} color="#FFFFFF" />
          </TouchableOpacity>
        </View>
      )}
      <DfxServicesButtons />
      <ScrollView
        testID="HomeWalletList"
        style={[styles.list, stylesHook.list]}
        contentContainerStyle={{ paddingBottom: listBottomPadding }}
      >
        {displayWallets.map((item, i) => (
          <TouchableOpacity
            key={i}
            testID={item.wallet ? item.testID : `${item.testID}Empty`}
            disabled={!item.wallet}
            onPress={item.onPress || (() => navigate('WalletsRoot', { screen: 'WalletAsset', params: { walletID: item.wallet?.getID() } }))}
          >
            {item.wallet ? (
              <BlueListItem
                title={item.title}
                subtitleNumberOfLines={1}
                subtitle={item.subtitle}
                Component={View}
                rightTitle={getPrivateText(formatBalance(item.wallet.getBalance(), item.wallet.getPreferredBalanceUnit(), true).toString())}
                rightTitleStyle={styles.walletBalance}
                chevron
              />
            ) : (
              <BlueListItem
                title={item.title}
                subtitleNumberOfLines={1}
                subtitle={item.subtitle}
                Component={View}
                {...(item.isActivated
                  ? {
                      rightElement: item.isCreatingLightning ? (
                        <ActivityIndicator />
                      ) : (
                        <SecondButton
                          testID={`${item.testID}Add`}
                          title={loc._.add}
                          icon={{ name: 'plus', type: 'font-awesome', color: 'white', size: 12 }}
                          onPress={item.onDummyPress}
                        />
                      ),
                    }
                  : {
                      rightTitle: loc.wallets.coming_soon,
                      rightTitleStyle: stylesHook.comingSoon,
                    })}
              />
            )}
          </TouchableOpacity>
        ))}
      </ScrollView>
      <FContainer ref={walletActionButtonsRef}>
        {wallet?.allowReceive() && (
          <FButton
            testID="ReceiveButton"
            text={loc.receive.header}
            onPress={onReceiveButtonPressed}
            icon={
              <View style={styles.receiveIcon}>
                <Icon name="arrow-down" size={buttonFontSize} type="font-awesome" color={colors.buttonAlternativeTextColor} />
              </View>
            }
          />
        )}
        <FButton
          testID="HomeScanButton"
          onPress={onScanButtonPressed}
          onLongPress={sendButtonLongPress}
          icon={
            <View style={styles.scanIconContainer}>
              <Image resizeMode="stretch" source={scanImage} />
              <Image style={styles.nfcImage} source={require('../../img/nfc.png')} />
            </View>
          }
          text={loc.send.details_scan}
        />
        {(wallet?.allowSend() || (wallet?.type === WatchOnlyWallet.type && wallet?.isHd())) && (
          <FButton
            onLongPress={sendButtonLongPress}
            onPress={sendButtonPress}
            text={loc.send.header}
            testID="SendButton"
            icon={
              <View style={styles.sendIcon}>
                <Icon name="arrow-down" size={buttonFontSize} type="font-awesome" color={colors.buttonAlternativeTextColor} />
              </View>
            }
          />
        )}
      </FContainer>
    </View>
  );
};

export default WalletHome;

WalletHome.navigationOptions = navigationStyle({}, (options, { theme, navigation, route }) => {
  if (Platform.OS === 'android') {
    return {
      ...options,
      headerShown: false,
      gestureEnabled: false,
    };
  }

  const stylesHook = StyleSheet.create({
    backupSeed: {
      height: 34,
      padding: 8,
      borderRadius: 8,
    },
    backupSeedText: {
      marginLeft: 4,
      color: theme.colors.buttonAlternativeTextColor,
      fontWeight: '600',
      fontSize: 14,
    },
  });

  return {
    ...options,
    headerLeft: () =>
      route?.params?.showsBackupSeed ? (
        <TouchableOpacity
          accessibilityRole="button"
          testID="backupSeed"
          style={stylesHook.backupSeed}
          onPress={() => {
            navigation.navigate('BackupSeedRoot', { screenName: 'BackupExplanation' });
          }}
        >
          <View style={styles.backupSeedContainer}>
            {route?.params?.backupWarning && <Icon name="warning-outline" type="ionicon" size={18} color="#FFFFFF" />}
            <Text style={stylesHook.backupSeedText}>
              {route?.params?.backupWarning ? loc.wallets.backupSeedWarning : loc.wallets.backupSeed}
            </Text>
          </View>
        </TouchableOpacity>
      ) : null,
    headerRight: () => (
      <TouchableOpacity
        accessibilityRole="button"
        testID="Settings"
        style={styles.walletDetails}
        onPress={() => navigation.navigate('Settings')}
      >
        <Icon name="more-horiz" type="material" size={22} color="#FFFFFF" />
      </TouchableOpacity>
    ),
    title: '',
    headerTransparent: true,
    headerStyle: {
      backgroundColor: 'transparent',
    },
    headerTintColor: '#FFFFFF',
    headerBackVisible: false,
    gestureEnabled: false,
  };
});

WalletHome.propTypes = {
  navigation: PropTypes.shape(),
};

const styles = StyleSheet.create({
  nfcImage: {
    width: 20,
    height: 20,
  },
  flex: {
    flex: 1,
  },
  walletDetails: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  navHeader: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    zIndex: 1,
  },
  backupSeedButton: {
    height: 34,
    padding: 8,
    borderRadius: 8,
  },
  backupSeedContainer: {
    flex: 1,
    flexDirection: 'row',
  },
  list: {
    flex: 1,
  },
  walletBalance: {
    color: 'white',
  },
  sendIcon: {
    transform: [{ rotate: I18nManager.isRTL ? '-225deg' : '225deg' }],
  },
  receiveIcon: {
    transform: [{ rotate: I18nManager.isRTL ? '45deg' : '-45deg' }],
  },
  scanIconContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
