'use client';

import { useEffect, useState } from 'react';

const messages = {
  unconfigured: 'Connect a Google Cloud uptime check to see results from its checker locations.',
  no_data: 'Google Cloud Monitoring reported no samples in the last ten minutes.',
  unavailable: 'Google Cloud Monitoring could not be reached. Check the backend credentials and configuration.',
};

export default function GoogleUptime() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  async function refresh(signal) {
    setLoading(true);
    try {
      const response = await fetch('/api/demo/google-uptime', { signal, cache: 'no-store' });
      if (!response.ok) throw new Error('Cloud check unavailable');
      setData(await response.json());
    } catch {
      if (!signal?.aborted) setData({ status: 'unavailable', regions: [] });
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, []);

  return <section className="panel incident-section">
    <div className="section-toolbar">
      <h2>Google Cloud uptime check</h2>
    <button type="button" disabled={loading} onClick={() => refresh()}>
      {loading ? 'Loading readings…' : 'Refresh readings'}
    </button>
    </div>
    {data && <div role="status">
      {data.status === 'ready' ? <ul className="cloud-readings">
        {data.regions.map(({ region, passed, observedAt }) => <li key={region}>
          <span>{region}</span><strong className={`state ${passed ? 'healthy' : 'failed'}`}>{passed ? 'Passed' : 'Failed'}</strong>
          <time dateTime={observedAt}>{new Date(observedAt).toLocaleString()}</time>
        </li>)}
      </ul> : <p>{messages[data.status]}</p>}
    </div>}
  </section>;
}
