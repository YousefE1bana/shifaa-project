import { feature012Operations } from '@shifaa/contracts/feature-012';
import Fastify from 'fastify';
import { expect, it } from 'vitest';
import {
  registerFeature012PrescribingRoutes,
  registerFeature012ReviewRoutes,
} from './feature-012.js';

it('exposes only the three draft and five review method/path tuples', async () => {
  const app = Fastify();
  try {
    const registered: string[] = [];
    app.addHook('onRoute', ({ method, url }) => registered.push(`${method} ${url}`));
    const outsideScope = (): never => {
      throw new Error('The route inventory check must not process a request');
    };
    await registerFeature012PrescribingRoutes(app, {
      service: {} as never,
      resolveScope: outsideScope,
    });
    await registerFeature012ReviewRoutes(app, {
      service: {} as never,
      resolveContext: outsideScope,
    });
    await app.ready();

    const expected = new Set<string>([
      'createPrescription',
      'updatePrescription',
      'runPrescriptionSafety',
      'acknowledgeWarning',
      'requestContraindicatedOverride',
      'getOverrideReviewCases',
      'transitionOverrideReviewAssignment',
      'decideOverride',
    ]);
    const operations = feature012Operations.filter(({ operationId }) => expected.has(operationId));
    expect(operations).toHaveLength(expected.size);
    expect(registered.sort()).toEqual(
      operations
        .map(({ method, path }) => `${method} /v1${path.replace(/\{([^}]+)\}/g, ':$1')}`)
        .sort(),
    );
  } finally {
    await app.close();
  }
});
