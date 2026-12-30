import { describe, expect, it } from 'vitest';
import { readGithub, readMaterial } from './materials';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const reply = (body: unknown, ok = true): Response => ({ ok, json: async () => body, text: async () => String(body) }) as unknown as Response;

describe('readMaterial', () => {
  it('reads plain text and markdown', async () => {
    expect(await readMaterial('notes.md', enc('# Gripper\nSorted 1,200 items per hour.'))).toEqual({ kind: 'text', text: '# Gripper\nSorted 1,200 items per hour.' });
  });
  it('says plainly what it can’t read', async () => {
    expect(await readMaterial('photo.heic', enc('xxxx'))).toEqual({ unread: 'unsupported' });
    expect(await readMaterial('empty.txt', enc('   '))).toEqual({ unread: 'empty' });
    expect(await readMaterial('broken.docx', enc('not a zip'))).toEqual({ unread: 'damaged' });
  });
});

describe('readGithub', () => {
  it('reads a project’s description and README', async () => {
    const get = (async (url: string) => url.endsWith('/readme') ? reply('Our gripper sorted 1,200 items per hour.\n```js\ncode()\n```') : reply({ name: 'gripper', description: 'Robotic recycling sorter', language: 'Python', topics: ['robotics'] })) as unknown as typeof fetch;
    const got = await readGithub('https://github.com/maya/gripper', get);
    expect(got).toMatchObject({ name: 'maya/gripper', url: 'https://github.com/maya/gripper' });
    expect('text' in got && got.text).toContain('Robotic recycling sorter');
    expect('text' in got && got.text).toContain('1,200 items');
    expect('text' in got && got.text).not.toContain('code()');
  });
  it('turns down other sites, and says when a project can’t be found or reached', async () => {
    expect(await readGithub('https://linkedin.com/in/maya')).toEqual({ unread: 'linkedin' });
    expect(await readGithub('https://maya.dev/portfolio')).toEqual({ unread: 'link' });
    expect(await readGithub('github.com/maya/secret', (async () => reply({}, false)) as unknown as typeof fetch)).toEqual({ unread: 'private' });
    expect(await readGithub('github.com/maya/x', (async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toEqual({ unread: 'offline' });
  });
});


import { pageText, readLink } from './materials';
describe('links', () => {
  it('reads the words of a page, not its scripts, styles or menus', () => {
    const html = '<html><head><style>p{}</style><script>var x=1</script></head><body><nav>Home About</nav><h1>Maya Torres</h1><p>Built a maze robot that escaped in 1:48 &amp; never got stuck.</p><ul><li>C++</li><li>ROS 2</li></ul><footer>© 2026</footer></body></html>';
    expect(pageText(html)).toBe('Maya Torres\nBuilt a maze robot that escaped in 1:48 & never got stuck.\nC++\nROS 2');
  });
  it('turns down LinkedIn with what to do, and other pages outside the app', async () => {
    expect(await readLink('linkedin.com/in/maya')).toEqual({ unread: 'linkedin' });
    expect(await readLink('maya.dev')).toEqual({ unread: 'link' });
  });
});
