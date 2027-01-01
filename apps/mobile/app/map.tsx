import { BootGate } from '../src/screens/Gate';
import { LiveMapScreen } from '../src/screens/LiveMapScreen';

export default function MapRoute() {
  return (
    <BootGate>
      <LiveMapScreen />
    </BootGate>
  );
}
