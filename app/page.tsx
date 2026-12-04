import 'server-only';
import { desk } from '../lib/service';
import { ReviewDesk } from './review-desk';

export const dynamic = 'force-dynamic';

export default function Home() {
  return <ReviewDesk initial={desk()} />;
}
