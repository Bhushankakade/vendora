import { NodeSDK } from '@opentelemetry/sdk-node';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';

let sdk: NodeSDK | null = null;

export function startTelemetry(): void {
  if (process.env.OTEL_ENABLED !== 'true' || sdk) {
    return;
  }
  sdk = new NodeSDK({
    serviceName: process.env.APP_NAME ?? 'vendora-api',
    instrumentations: [getNodeAutoInstrumentations()],
  });
  sdk.start();
}

export async function shutdownTelemetry(): Promise<void> {
  if (sdk) {
    await sdk.shutdown();
    sdk = null;
  }
}
