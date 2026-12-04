import type { Metadata } from 'next';
import '@fontsource-variable/roboto';
import './styles.css';

export const metadata: Metadata = { title: 'PAYGATE · Treasury review', description: 'A private, simulated treasury review desk.' };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
