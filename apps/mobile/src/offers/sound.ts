import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import { enablePlaybackMode } from '../audioMode';

let player: AudioPlayer | null = null;
let ringing = false;

/** In-app ringing respects the silent switch. Voice notes keep their own mode afterwards. */
export async function startOfferSound(): Promise<void> {
  if (ringing) return;
  ringing = true;
  await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: false, shouldRouteThroughEarpiece: false });
  player = createAudioPlayer(require('../../assets/sounds/incoming_service.wav'));
  player.loop = true;
  player.play();
}

export async function stopOfferSound(): Promise<void> {
  ringing = false;
  player?.pause();
  player?.remove();
  player = null;
  await enablePlaybackMode();
}
