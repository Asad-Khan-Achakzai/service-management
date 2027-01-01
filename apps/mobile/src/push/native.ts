import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

type NativeOffer = {
  canUseFullScreenIntent: () => boolean;
  openFullScreenSettings: () => void;
  stopOffer: (assignmentId: string) => void;
  setApiBase: (url: string) => void;
};

const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativeOffer>('VspIncomingOffer') : null;

export const incomingOfferNative = {
  canUseFullScreenIntent: () => native?.canUseFullScreenIntent() ?? true,
  openFullScreenSettings: () => native?.openFullScreenSettings(),
  stopOffer: (assignmentId: string) => native?.stopOffer(assignmentId),
  setApiBase: (url: string) => native?.setApiBase(url)
};
