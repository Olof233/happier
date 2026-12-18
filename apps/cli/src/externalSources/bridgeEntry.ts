import { runBridge } from './hookBridge';

/** Hook/plugin bridge argv is consumed before CLI startup side effects. */
export async function runExternalSourcesBridgeFromArgv(argv: readonly string[]): Promise<boolean> {
  if (argv[0] !== '--bridge') return false;
  await runBridge([...argv.slice(1)]);
  return true;
}
