import { describe, expect, it } from 'vitest';
import { addLive, closeTab, moveTab, openTab } from './tabs';

const s = { order: ['a', 'b', 'c'], closed: [], active: 'b' };

describe('tabs', () => {
  it('moves, closes, keeps closed tabs closed and reopens', () => {
    expect(moveTab(s, 'c', 'a').order).toEqual(['c', 'a', 'b']);
    expect(moveTab(s, 'a', 'overview')).toBe(s);
    const closed = closeTab(s, 'b');
    expect(closed).toMatchObject({ order: ['a', 'c'], active: 'a' });
    expect(addLive(closed, 'b')).toBe(closed);
    expect(openTab(closed, 'b')).toMatchObject({ order: ['a', 'c', 'b'], closed: [], active: 'b' });
  });
});
