'use client';

import dynamic from 'next/dynamic';

// Next 15+ rejects `next/dynamic` with `ssr: false` inside Server Components,
// so the client-only telemetry mount lives in this client module and the root
// layout renders it like any other component. `useTelemetry` still never runs
// on the server.
const TelemetryProviderLazy = dynamic(() => import('./TelemetryProvider'), {
  ssr: false,
});

export default TelemetryProviderLazy;
