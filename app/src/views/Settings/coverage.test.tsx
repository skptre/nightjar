import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NightjarDB } from '@/db/database';
import { Coverage, requestUrl } from './Coverage';

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@/providers/DatabaseProvider', () => ({ useDatabase: () => ({ db: state.db }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
let db: NightjarDB;
beforeEach(async () => {
  db = await NightjarDB.createInMemory(); state.db = db;
  await db.run("INSERT INTO companies_meta (slug,name) VALUES ('stripe','Stripe'),('quiet','Quiet Labs')");
  const add = (id: string, company: string): Promise<void> => db.run('INSERT INTO postings_cache (id,data,synced_at) VALUES (?,?,?)', [id, JSON.stringify({ company, company_slug: company.toLowerCase() }), 'x']);
  await add('1', 'Stripe'); await add('2', 'Stripe'); await add('3', 'Listed Co'); await add('local-1', 'Mine');
});
afterEach(async () => { cleanup(); localStorage.clear(); await db.close(); });
const look = async (text: string): Promise<void> => { fireEvent.change(await screen.findByLabelText('Companies covered'), { target: { value: text } }); };

it('says what is covered, what only comes from a list, and what is missing', async () => {
  render(<MemoryRouter><Coverage /></MemoryRouter>);
  expect((await screen.findByText(/read from their own job pages/)).textContent).toBe('2 companies, read from their own job pages, plus community lists. 2 have something open now.');
  await look('stripe'); expect(screen.getByText('2 open roles')).toBeTruthy(); expect(screen.queryByText(/on GitHub/)).toBeNull();
  await look('quiet'); expect(screen.getByText('Nothing open for students right now')).toBeTruthy();
  await look('listed'); expect(screen.getByText('1 open role, from a community list')).toBeTruthy();
  await look('Mine'); expect(screen.getByText('Nightjar doesn’t read Mine yet.')).toBeTruthy(); expect(screen.getByRole('button', { name: 'Ask for Mine on GitHub' })).toBeTruthy();
  expect(requestUrl('A&B')).toContain('title=Add%20A%26B');
});
