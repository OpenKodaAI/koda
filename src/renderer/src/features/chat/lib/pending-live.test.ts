import { pendingAnnouncement } from './pending-live';

describe('pendingAnnouncement', () => {
  it('says nothing for a request that does not expire, or is far from it', () => {
    expect(pendingAnnouncement({ held: false, secondsLeft: null })).toBeUndefined();
    expect(pendingAnnouncement({ held: false, secondsLeft: 3_600 })).toBeUndefined();
  });

  it('announces only at the thresholds', () => {
    expect(pendingAnnouncement({ held: false, secondsLeft: 300 })).toBe('expiresSoon');
    expect(pendingAnnouncement({ held: false, secondsLeft: 61 })).toBe('expiresSoon');
    expect(pendingAnnouncement({ held: false, secondsLeft: 60 })).toBe('expiresMinute');
    expect(pendingAnnouncement({ held: false, secondsLeft: 1 })).toBe('expiresMinute');
    expect(pendingAnnouncement({ held: false, secondsLeft: 0 })).toBe('expired');
  });

  it('announces a held answer before anything else', () => {
    expect(pendingAnnouncement({ held: true, secondsLeft: 0 })).toBe('held');
  });
});
