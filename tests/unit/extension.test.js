import('node:test').then(async ({test}) => {
  const assert = (await import('node:assert/strict')).default;
  await import('../../extension/core/seek.js');
  await import('../../extension/adapters/custom-rules.js');
  await import('../../extension/core/hls-utils.js');
  await import('../../extension/core/storyboard.js');
  await import('../../extension/core/companion-client.js');
  const {parseTimestamp, validateSiteRules, matchesHost, publicMediaUrl, readPlaylist, sampleTimes,
    companionRequest, checkCompanionStatus} = globalThis.FrameVault;

  test('parses deep links and gives explicit hash timestamps priority', () => {
    const parse = suffix => parseTimestamp('https://example.com/watch' + suffix);
    assert.equal(parse('?t=12.5'), 12.5);
    assert.equal(parse('?t=12#fv_t=1h2m3s'), 3723);
    assert.equal(parse('#t=2%3A04'), 124);
    assert.equal(parse('?t=12#t=bad'), 12);
    assert.equal(parse('#t=0'), 0);
    for (const value of ['-2', 'Infinity', '1:99', '1e2', '']) assert.equal(parse('?t=' + value), null);
  });

  test('validates custom site rules without permitting executable fields', () => {
    const input = JSON.parse('[{"hostname":"EXAMPLE.com","videoSelector":"main video"}]');
    assert.deepEqual(validateSiteRules(input), [{hostname: 'example.com', videoSelector: 'main video'}]);
    assert.equal(matchesHost('video.example.com', 'example.com'), true);
    assert.equal(matchesHost('badexample.com', 'example.com'), false);
    for (const rules of [{}, [null], [{hostname: '*.example.com'}], [{hostname: 'https://example.com'}],
      [{hostname: 'example.com', script: 'anything'}], [{hostname: 'example.com', coverSelector: 4}]]) {
      assert.throws(() => validateSiteRules(rules));
    }
  });

  test('allows relative media URLs and refuses credentials, non-web schemes and local targets', () => {
    assert.equal(publicMediaUrl('seg.ts?token=abc#part', 'https://media.example.com/hls/index.m3u8'),
      'https://media.example.com/hls/seg.ts?token=abc');
    for (const url of ['file:///etc/hosts', 'data:text/plain,hello', 'http://127.1/a',
      'http://2130706433/a', 'http://[::ffff:127.0.0.1]/a', 'http://service.local/a',
      'http://host.localhost./a', 'https://user:secret@example.com/a', 'https://example.com:8080/a']) {
      assert.throws(() => publicMediaUrl(url), url);
    }
  });

  test('resolves HLS segment windows and initialization maps and validates every URI', () => {
    const base = 'https://media.example.com/main.m3u8';
    const result = readPlaylist('#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4.5,\na.m4s\n#EXTINF:5.5,\nb.m4s\n#EXT-X-ENDLIST', base);
    assert.deepEqual(result.segments.map(({start, end}) => [start, end]), [[0, 4.5], [4.5, 10]]);
    assert.equal(result.segments[1].map, 'https://media.example.com/init.mp4');
    assert.equal(result.ended, true);
    assert.throws(() => readPlaylist('#EXTM3U\n#EXTINF:4,\nhttp://127.0.0.1/a', base));
    assert.throws(() => readPlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:4,\na.ts', base));
    assert.deepEqual(readPlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nv.m3u8', base).variants,
      ['https://media.example.com/v.m3u8']);
  });

  test('samples evenly across the storyboard without touching the last frame', () => {
    assert.deepEqual(sampleTimes(12, 3), [2, 6, 10]);
    assert.deepEqual(sampleTimes(0.4, 1), [0.2]);
    assert.deepEqual(sampleTimes(Infinity, 3), []);
    assert.deepEqual(sampleTimes(10, 0), []);
  });

  test('checkCompanionStatus distinguishes offline, missing token, invalid token and connected', async () => {
    const { createServer } = await import('node:http');
    const server = createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === 'POST' && req.url === '/api/pairing/verify') {
        if (req.headers['x-framevault-token'] === 'good-token') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ valid: true, paired: true }));
          return;
        }
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid pairing token' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const port = server.address().port;
    try {
      assert.deepEqual(await checkCompanionStatus({ companionPort: port, companionToken: '' }),
        { state: 'needs-pairing', reason: 'missing', port });
      assert.deepEqual(await checkCompanionStatus({ companionPort: port, companionToken: 'bad-token' }),
        { state: 'needs-pairing', reason: 'invalid', port });
      assert.deepEqual(await checkCompanionStatus({ companionPort: port, companionToken: 'good-token' }),
        { state: 'connected', port });
      await assert.rejects(
        () => companionRequest({ companionPort: port, companionToken: 'bad-token' }, '/api/pairing/verify', {}),
        (error) => error.unauthorized === true && error.status === 401 && !error.unreachable
      );
    } finally {
      await new Promise((done) => server.close(done));
    }
    assert.deepEqual(await checkCompanionStatus({ companionPort: port, companionToken: 'good-token' }),
      { state: 'offline', port });
  });
});
