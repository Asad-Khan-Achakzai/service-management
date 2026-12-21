import { Redirect } from 'expo-router';
import { landingSurface } from '../src/copy.js';
import { BootGate } from '../src/screens/Gate';
import { useSession } from '../src/session';

export default function Index() {
  const session = useSession();
  return (
    <BootGate>
      {landingSurface(session.workspace?.surfaces ?? [], session.workspace?.landing) === 'driver'
        ? <Redirect href="/(driver)" />
        : <Redirect href="/(manager)" />}
    </BootGate>
  );
}
