import { useCallback, useEffect, useState } from 'react';
import { everyWhileVisible } from '../utils/whileVisible';
import { useSearchParams } from 'react-router-dom';
import {
  cancelSocialPost, checkSocialChannel, createSocialChannel, deleteSocialChannel,
  deleteSocialVideo, fetchMetaPending, fetchSocialAutomation, fetchSocialBestTimes, fetchSocialChannelOptions, fetchSocialChannels,
  fetchSocialPost, fetchSocialPosts, fetchSocialTopShares, fetchAllSocialVideos, fetchSocialVideos, finishMetaConnect, generateSocialVideo,
  publishSocialPostNow, refreshSocialInsights, retrySocialDelivery, testSocialChannel,
  updateSocialAutomation, updateSocialChannel,
  startMetaConnect, updateItem,
  type MetaPendingPage, type SocialSharesReport, type SocialAutomationConfig, type SocialAutomationKind, type SocialChannelOption, type SocialChannelRow,
  type SocialPlatformCaps, type SocialPostFilters, type SocialPostRow, type SocialVideoRenditionRow,
} from '../api';
import { ItemSearch, type MenuItemSelection } from '../components/ItemSearch';
import {
  Badge, Btn, Card, ErrorMsg, Input, Modal, ModalActions, PageHeader, PageShell, Pagination, Select, Spinner, TabScrollRow, InlineIcon,
} from '../components/SharedUI';
import { useCurrentUserPermissions } from '../hooks/usePermissions';
import { usePageTitle } from '../hooks/usePageTitle';
import { AnnouncementModal } from './social/AnnouncementModal';
import { CalendarTab } from './social/CalendarTab';
import { CommentsTab } from './social/CommentsTab';
import { ComposeModal } from './social/ComposeModal';
import { SocialPosterMaker } from '../components/socialposter/SocialPosterMaker';
import { PLATFORM_LABELS, bestTimesHint, navigateTo } from './social/composer';
import { Download, Heart, MessageCircle, MousePointerClick, Play, Share2, ShoppingBag } from 'lucide-react';
import { inputFont } from '../utils/cssVars';

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'draft', label: 'Drafts' },
  { value: 'awaiting_approval', label: 'Awaiting approval' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'queued', label: 'Queued' },
  { value: 'published', label: 'Published' },
  { value: 'partial_failure', label: 'Partly failed' },
  { value: 'failed', label: 'Failed' },
  { value: 'cancelled', label: 'Cancelled' },
];

const SOURCE_LABELS: Record<string, string> = {
  announcement: 'Announcement',
  auto_special: 'Auto · daily special',
  auto_new_item: 'Auto · new on the menu',
  auto_featured: "Auto · chef's pick",
  auto_weekly: "Auto · this week's specials",
  auto_stock: 'Auto · back in stock',
  auto_hours: 'Auto · opening hours',
  channel_test: 'Test post',
};

const LANGUAGE_OPTIONS = [
  { value: 'both', label: 'English, then Dhivehi under it' },
  { value: 'en', label: 'English only' },
  { value: 'dv', label: 'Dhivehi only (English when none written)' },
];

const EDITABLE = ['draft', 'scheduled', 'awaiting_approval'];

const STATUS_COLORS: Record<string, 'green' | 'gray' | 'red' | 'orange' | 'blue'> = {
  published: 'green',
  draft: 'gray',
  scheduled: 'blue',
  queued: 'blue',
  processing: 'blue',
  partial_failure: 'orange',
  unknown: 'orange',
  skipped: 'orange',
  failed: 'red',
  cancelled: 'gray',
  dry_run: 'gray',
};

/**
 * Social Hub (docs/SOCIAL_SHARING_PLAN.md, phase 2): compose posts to the
 * business's own accounts, watch the queue/history, and (owner-only) manage
 * channel connections. Credentials are write-only — the UI only ever sees
 * masked summaries.
 */
export function SocialHubPage() {
  usePageTitle('Social Hub');
  const { can } = useCurrentUserPermissions();
  const canCompose = can('social.compose');
  const canChannels = can('social.channels.manage');

  const [tab, setTab] = useState<'posts' | 'make' | 'calendar' | 'comments' | 'automation' | 'videos' | 'channels'>('posts');
  // A picture made under Make a post, on its way to the composer.
  const [madePost, setMadePost] = useState<{ imageUrl: string; caption: string } | null>(null);
  const [channels, setChannels] = useState<SocialChannelRow[]>([]);
  const [platforms, setPlatforms] = useState<Record<string, SocialPlatformCaps>>({});
  const [posts, setPosts] = useState<SocialPostRow[]>([]);
  const [meta, setMeta] = useState({ current_page: 1, last_page: 1, total: 0 });
  const [filters, setFilters] = useState<SocialPostFilters>({ page: 1, status: '', include_tests: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [composing, setComposing] = useState<SocialPostRow | 'new' | null>(null);
  const [editingChannel, setEditingChannel] = useState<SocialChannelRow | 'new' | null>(null);
  const [metaAvailable, setMetaAvailable] = useState(false);
  const [announcing, setAnnouncing] = useState(false);
  const [notice, setNotice] = useState('');
  const [searchParams, setSearchParams] = useSearchParams();
  const metaState = searchParams.get('meta_connect');
  const metaError = searchParams.get('meta_error');
  // "Share" from the menu (?compose=item:12) or a special (?compose=special:3).
  const composeParam = searchParams.get('compose');
  const composeInitial = (() => {
    const m = /^(item|special):(\d+)$/.exec(composeParam ?? '');
    if (!m) return null;
    return m[1] === 'item' ? { itemId: Number(m[2]) } : { specialId: Number(m[2]) };
  })();
  const clearComposeParam = useCallback(() => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('compose');
      return next;
    }, { replace: true });
  }, [setSearchParams]);
  useEffect(() => {
    if (composeInitial && canCompose) setComposing('new');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composeParam, canCompose]);
  const clearMetaParams = useCallback(() => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('meta_connect');
      next.delete('meta_error');
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  // Back from Facebook: the Channels tab is where the result belongs.
  useEffect(() => {
    if (metaState || metaError) setTab('channels');
  }, [metaState, metaError]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const postsRes = await fetchSocialPosts(filters);
      setPosts(postsRes.posts);
      setMeta(postsRes.meta);
      if (canChannels) {
        const chRes = await fetchSocialChannels();
        setChannels(chRes.channels);
        setPlatforms(chRes.platforms);
        setMetaAvailable(Boolean(chRes.meta_connect?.available));
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [canChannels, filters]);

  useEffect(() => { void load(); }, [load]);

  return (
    <PageShell>
      <PageHeader
        section="Customers & Marketing"
        title="Social Hub"
        subtitle="Post to the business's Facebook, Instagram, Telegram and Viber"
        action={canCompose ? (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Btn variant="secondary" onClick={() => setAnnouncing(true)} title="A closure, new hours or a greeting: to the channels and the TV board at once">Announcement</Btn>
            <Btn onClick={() => setComposing('new')}>+ New post</Btn>
          </div>
        ) : undefined}
      />

      {/* Six tabs do not fit a phone's width; the strip scrolls, as the hub tabs do.
          "Videos" and "Channels" were cut off and out of reach (phone sweep 2026-10-08). */}
      <TabScrollRow fit style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        <Btn small aria-current={tab === 'posts' ? 'page' : undefined} variant={tab === 'posts' ? 'primary' : 'secondary'} onClick={() => setTab('posts')}>Posts</Btn>
        <Btn small aria-current={tab === 'make' ? 'page' : undefined} variant={tab === 'make' ? 'primary' : 'secondary'} onClick={() => setTab('make')}>Make a post</Btn>
        <Btn small aria-current={tab === 'calendar' ? 'page' : undefined} variant={tab === 'calendar' ? 'primary' : 'secondary'} onClick={() => setTab('calendar')}>Calendar</Btn>
        <Btn small aria-current={tab === 'comments' ? 'page' : undefined} variant={tab === 'comments' ? 'primary' : 'secondary'} onClick={() => setTab('comments')}>Comments</Btn>
        <Btn small aria-current={tab === 'automation' ? 'page' : undefined} variant={tab === 'automation' ? 'primary' : 'secondary'} onClick={() => setTab('automation')}>
          Automation
        </Btn>
        <Btn small aria-current={tab === 'videos' ? 'page' : undefined} variant={tab === 'videos' ? 'primary' : 'secondary'} onClick={() => setTab('videos')}>
          Videos
        </Btn>
        {canChannels && (
          <Btn small aria-current={tab === 'channels' ? 'page' : undefined} variant={tab === 'channels' ? 'primary' : 'secondary'} onClick={() => setTab('channels')}>
            Channels
          </Btn>
        )}
      </TabScrollRow>

      {error && <ErrorMsg message={error} />}
      {notice && (
        <p role="status" style={{ fontSize: 13, color: 'var(--color-success-strong)', margin: '0 0 12px' }}>{notice}</p>
      )}
      {tab === 'posts' ? (
        <PostList
          posts={posts}
          meta={meta}
          loading={loading}
          filters={filters}
          onFilters={(patch) => setFilters((f) => ({ ...f, ...patch }))}
          onChanged={load}
          onEdit={canCompose ? (p) => setComposing(p) : undefined}
        />
      ) : tab === 'make' ? (
        <SocialPosterMaker
          canCompose={canCompose}
          onSend={(post) => { setMadePost(post); setComposing('new'); }}
        />
      ) : tab === 'calendar' ? (
        <CalendarTab
          canSchedule={can('social.schedule')}
          canEditRules={can('social.publish')}
          onEdit={canCompose ? (p) => setComposing(p) : undefined}
        />
      ) : tab === 'comments' ? (
        <CommentsTab canReply={can('social.publish')} />
      ) : loading ? <Spinner /> : tab === 'automation' ? (
        <AutomationSettings canEdit={can('social.publish')} />
      ) : tab === 'videos' ? (
        <VideoStudio canGenerate={can('social.compose')} />
      ) : (
        <ChannelList
          channels={channels}
          metaAvailable={metaAvailable}
          metaError={metaError}
          onDismissError={clearMetaParams}
          onEdit={setEditingChannel}
          onChanged={load}
        />
      )}

      {announcing && (
        <AnnouncementModal
          onClose={() => setAnnouncing(false)}
          onSaved={(message) => { setAnnouncing(false); setNotice(message); void load(); }}
          canCompose={canCompose}
          canSchedule={can('social.schedule')}
          canPublish={can('social.publish')}
          canSignage={can('signage.manage')}
        />
      )}
      {composing && (
        <ComposeModal
          post={composing === 'new' ? null : composing}
          initial={composing === 'new' ? (madePost ?? composeInitial) : null}
          onClose={() => { setComposing(null); setMadePost(null); clearComposeParam(); }}
          onSaved={() => { setComposing(null); clearComposeParam(); if (madePost) { setMadePost(null); setTab('posts'); } void load(); }}
          canCompose={canCompose}
          canPublish={can('social.publish')}
          canSchedule={can('social.schedule')}
        />
      )}
      {editingChannel && (
        <ChannelModal
          channel={editingChannel === 'new' ? null : editingChannel}
          platforms={platforms}
          onClose={() => setEditingChannel(null)}
          onSaved={() => { setEditingChannel(null); void load(); }}
        />
      )}
      {tab === 'channels' && canChannels && !loading && (
        <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {metaAvailable ? (
            <ConnectWithFacebookButton label="Connect with Facebook" />
          ) : (
            <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
              One-click Facebook/Instagram connect needs SOCIAL_META_APP_ID and SOCIAL_META_APP_SECRET on the server.
            </span>
          )}
          <Btn variant="secondary" onClick={() => setEditingChannel('new')}>+ Connect with a token</Btn>
        </div>
      )}
      {metaState && canChannels && (
        <MetaPagesModal
          state={metaState}
          onClose={clearMetaParams}
          onSaved={() => { clearMetaParams(); void load(); }}
        />
      )}
    </PageShell>
  );
}

function PostList({ posts, meta, loading, filters, onFilters, onChanged, onEdit }: {
  posts: SocialPostRow[];
  meta: { current_page: number; last_page: number; total: number };
  loading: boolean;
  filters: SocialPostFilters;
  onFilters: (patch: SocialPostFilters) => void;
  onChanged: () => void;
  onEdit?: (post: SocialPostRow) => void;
}) {
  const { can } = useCurrentUserPermissions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try { await fn(); onChanged(); } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const filterBar = (
    <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
      <Select
        label="Status"
        options={STATUS_OPTIONS}
        value={filters.status ?? ''}
        onChange={(v) => onFilters({ status: v, page: 1 })}
        style={{ minWidth: 170 }}
        aria-label="Filter by status"
      />
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, minHeight: 44, cursor: 'pointer' }}>
        <input
          type="checkbox"
          checked={Boolean(filters.include_tests)}
          onChange={(e) => onFilters({ include_tests: e.target.checked, page: 1 })}
        />
        Show test posts
      </label>
      <span style={{ fontSize: 12, color: 'var(--color-text-muted)', minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>
        {meta.total} post{meta.total === 1 ? '' : 's'}
      </span>
    </div>
  );

  if (loading) {
    return <>{filterBar}<Spinner /></>;
  }

  if (posts.length === 0) {
    return (
      <>
        {filterBar}
        <Card style={{ padding: 24, textAlign: 'center', color: 'var(--color-text-muted)', fontSize: 13 }}>
          {filters.status || filters.include_tests ? 'No posts match these filters.' : 'No posts yet. Compose one to get started.'}
        </Card>
      </>
    );
  }

  return (
    <div>
      {filterBar}
      <div style={{ display: 'grid', gap: 12 }}>
        {error && <ErrorMsg message={error} />}
        {posts.map((post) => (
          <Card key={post.id} style={{ padding: '14px 16px' }}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              {post.snapshot.image_url && (
                <img
                  src={post.snapshot.image_url}
                  alt=""
                  style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 10, flexShrink: 0 }}
                />
              )}
              <div style={{ flex: '1 1 240px', minWidth: 0 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <Badge label={post.status.replace(/_/g, ' ')} color={STATUS_COLORS[post.status] ?? 'gray'} />
                  {post.dry_run && <Badge label="Dry run — nothing sent" color="gray" />}
                  {SOURCE_LABELS[post.source] && <Badge label={SOURCE_LABELS[post.source]} color={post.source === 'channel_test' ? 'gray' : 'purple'} />}
                  {post.media_type === 'video' && <Badge label="Video" color="brown" />}
                  {post.media_type === 'carousel' && <Badge label={`${post.snapshot.images?.length ?? 0} photos`} color="brown" />}
                  {post.scheduled_at && post.status === 'scheduled' && (
                    <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                      for {new Date(post.scheduled_at).toLocaleString()}
                    </span>
                  )}
                  <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                    {post.created_at ? new Date(post.created_at).toLocaleString() : ''}
                  </span>
                </div>
                <p style={{
                  margin: '6px 0 0', fontSize: 13, whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere', color: 'var(--color-text)',
                }}>
                  {post.snapshot.caption}
                </p>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                  {post.deliveries.map((d) => (
                    <span
                      key={d.id}
                      title={d.error_message ?? undefined}
                      style={{
                        display: 'inline-flex', alignItems: 'center', gap: 4,
                        fontSize: 11, fontWeight: 700, padding: '3px 8px', borderRadius: 999,
                        border: '1px solid var(--color-border)', color: 'var(--color-text-secondary)',
                      }}
                    >
                      {PLATFORM_LABELS[d.channel?.platform ?? ''] ?? d.channel?.platform} · {d.status}
                      {((d.visits ?? 0) > 0 || (d.orders ?? 0) > 0) && (
                        <span data-testid="delivery-traffic" title="Visits through this post's link, and web orders that followed" style={{ fontWeight: 500, color: 'var(--color-text-muted)' }}>
                          {' · '}<InlineIcon icon={MousePointerClick} size={12} />{d.visits ?? 0} visit{d.visits === 1 ? '' : 's'}
                          {(d.orders ?? 0) > 0 && <>{' · '}<InlineIcon icon={ShoppingBag} size={12} />{d.orders} order{d.orders === 1 ? '' : 's'}</>}
                        </span>
                      )}
                      {d.insights && (
                        <span
                          data-testid="delivery-insights"
                          title={d.insights_at ? `As of ${new Date(d.insights_at).toLocaleString()}` : undefined}
                          style={{ fontWeight: 500, color: 'var(--color-text-muted)' }}
                        >
                          {' · '}<InlineIcon icon={Heart} size={12} />{d.insights.likes ?? 0}<span className="sr-only"> likes</span>
                          {' · '}<InlineIcon icon={MessageCircle} size={12} />{d.insights.comments ?? 0}<span className="sr-only"> comments</span>
                          {typeof d.insights.shares === 'number' && <>{' · '}<InlineIcon icon={Share2} size={12} />{d.insights.shares}<span className="sr-only"> shares</span></>}
                        </span>
                      )}
                      {d.permalink && (
                        <a href={d.permalink} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--color-primary)' }}>
                          view
                        </a>
                      )}
                      {can('social.publish')
                        && ['failed', 'unknown', 'skipped'].includes(d.status) && (
                        <button
                          onClick={() => { void act(() => retrySocialDelivery(post.id, d.id)); }}
                          disabled={busy}
                          style={{
                            border: 'none', background: 'transparent', cursor: 'pointer',
                            color: 'var(--color-primary)', font: 'inherit', padding: 0,
                          }}
                        >
                          retry
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
                {['published', 'partial_failure'].includes(post.status)
                  && post.deliveries.some((d) => d.status === 'published' && ['facebook', 'instagram'].includes(d.channel?.platform ?? '')) && (
                  <Btn small variant="secondary" disabled={busy} title="Fetch likes, comments and shares from the platform" onClick={() => { void act(() => refreshSocialInsights(post.id)); }}>
                    Refresh stats
                  </Btn>
                )}
                {onEdit && EDITABLE.includes(post.status) && (
                  <Btn small variant="secondary" disabled={busy} onClick={() => onEdit(post)}>Edit</Btn>
                )}
                {can('social.publish') && EDITABLE.includes(post.status) && (
                  <>
                    <Btn small disabled={busy} onClick={() => { void act(() => publishSocialPostNow(post.id)); }}>
                      {post.status === 'awaiting_approval' ? 'Approve & post' : 'Post now'}
                    </Btn>
                    <Btn small variant="secondary" disabled={busy} onClick={() => { void act(() => cancelSocialPost(post.id)); }}>
                      {post.status === 'awaiting_approval' ? 'Reject' : 'Cancel'}
                    </Btn>
                  </>
                )}
              </div>
            </div>
          </Card>
        ))}
      </div>
      <Pagination page={meta.current_page} totalPages={meta.last_page} onChange={(p) => onFilters({ page: p })} />
    </div>
  );
}

const AUTOMATION_KINDS: { kind: SocialAutomationKind; title: string; blurb: string; variables: string; eventDriven?: boolean }[] = [
  {
    kind: 'special',
    title: 'Daily special',
    blurb: 'Each day at the chosen time, one post advertising an active special. Nothing is posted when no special is active. Items without a real photo skip Instagram and post caption-only elsewhere.',
    variables: '{item} {name_dv} {price} {badge} {description} {link}',
  },
  {
    kind: 'new_item',
    title: 'New on the menu',
    blurb: 'Each day at the chosen time, one item that joined the menu recently and has a real photo, oldest first, each announced once. An item without a photo waits until it has one.',
    variables: '{item} {name_dv} {price} {description} {category} {link}',
  },
  {
    kind: 'featured',
    title: "Chef's pick",
    blurb: "On the chosen weekdays, one of the items marked as a Chef's pick (the same ones the website, order app and TV board show), rotating so the one posted longest ago goes next.",
    variables: '{item} {name_dv} {price} {description} {category} {link}',
  },
  {
    kind: 'weekly',
    title: "This week's specials",
    blurb: 'On the chosen weekdays, one post with a generated picture listing the specials running in the next seven days: dish, price and days. Nothing posts in a week without specials. The picture means Instagram can take it.',
    variables: '{specials} {week} {link}',
  },
  {
    kind: 'stock',
    title: 'Back in stock',
    blurb: "When an item goes unavailable and comes back, a post saying so. Only chef's picks unless you untick that, only after it was gone for the hours below (a short snooze is not news), and once per item per day.",
    variables: '{item} {name_dv} {price} {description} {category} {link}',
    eventDriven: true,
  },
  {
    kind: 'hours',
    title: 'Opening hours & closures',
    blurb: 'When a closure is added to the schedule or the weekly hours change, a post saying so, worked out from the same hours the website shows, and the same line on the TV board. Closures already behind us, or taken off, are not news.',
    variables: '{day} {reason} {back} {link}',
    eventDriven: true,
  },
];

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function AutomationSettings({ canEdit }: { canEdit: boolean }) {
  const [configs, setConfigs] = useState<Record<SocialAutomationKind, SocialAutomationConfig> | null>(null);
  const [options, setOptions] = useState<SocialChannelOption[]>([]);
  const [hint, setHint] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([fetchSocialAutomation(), fetchSocialChannelOptions()])
      .then(([auto, ch]) => {
        setConfigs(auto.automations);
        setOptions(ch.channels);
      })
      .catch((e: Error) => setError(e.message));
    // The best-times line is a nice-to-have: silence on failure.
    fetchSocialBestTimes().then((r) => setHint(bestTimesHint(r.best_times))).catch(() => {});
  }, []);

  if (error) return <ErrorMsg message={error} />;
  if (configs === null) return <Spinner />;

  return (
    <div style={{ display: 'grid', gap: 14, maxWidth: 680 }}>
      <MostSharedCard canEdit={canEdit} />
      {AUTOMATION_KINDS.map((meta) => (
        <AutomationCard
          key={meta.kind}
          meta={meta}
          config={configs[meta.kind]}
          options={options}
          canEdit={canEdit}
          hint={hint}
          onSaved={(all) => setConfigs(all)}
        />
      ))}
    </div>
  );
}

/**
 * What customers pass on (owner's shortlist, 2026-09-24): the Share
 * buttons on the website and order app report each share, and the most
 * shared dishes are offered to the chef's-pick rotation in one tap.
 */
function MostSharedCard({ canEdit }: { canEdit: boolean }) {
  const [report, setReport] = useState<SocialSharesReport | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    fetchSocialTopShares(30).then(setReport).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);

  const feature = async (itemId: number) => {
    setBusy(itemId);
    setError('');
    try {
      await updateItem(itemId, { is_featured: true });
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (report === null && !error) return null;

  return (
    <Card style={{ padding: '16px 18px' }} data-testid="most-shared">
      <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>Most shared by customers</div>
      <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: '0 0 10px', lineHeight: 1.5 }}>
        Every Share button on the website and order app reports here. Last 30 days: {report?.total ?? 0} share{report?.total === 1 ? '' : 's'}.
        A dish people pass on is a good chef's pick.
      </p>
      {error && <ErrorMsg message={error} />}
      {report && report.items.length === 0 ? (
        <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0 }}>Nothing shared yet.</p>
      ) : (
        <div style={{ display: 'grid', gap: 6 }}>
          {report?.items.map((it) => (
            <div key={it.item_id} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }} data-testid={`shared-item-${it.item_id}`}>
              {it.image_url && <img src={it.image_url} alt="" style={{ width: 36, height: 36, borderRadius: 8, objectFit: 'cover' }} />}
              <span style={{ flex: '1 1 160px', fontSize: 13 }}>
                <strong>{it.name}</strong> <span style={{ color: 'var(--color-text-muted)' }}>· {it.shares} share{it.shares === 1 ? '' : 's'}</span>
              </span>
              {it.is_featured ? (
                <Badge label="Chef's pick" color="green" />
              ) : canEdit ? (
                <Btn small variant="secondary" disabled={busy === it.item_id} onClick={() => { void feature(it.item_id); }}>Make a chef's pick</Btn>
              ) : null}
            </div>
          ))}
          {report && report.categories.length > 0 && (
            <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--color-text-muted)' }}>
              Categories: {report.categories.map((c) => `${c.name} (${c.shares})`).join(', ')}
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

function AutomationCard({ meta, config: initial, options, canEdit, hint, onSaved }: {
  meta: typeof AUTOMATION_KINDS[number];
  config: SocialAutomationConfig;
  options: SocialChannelOption[];
  canEdit: boolean;
  /** "Your posts do best around …", from the stored insights; null until there is enough data. */
  hint?: string | null;
  onSaved: (all: Record<SocialAutomationKind, SocialAutomationConfig>) => void;
}) {
  const [config, setConfig] = useState<SocialAutomationConfig>(initial);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const set = (patch: Partial<SocialAutomationConfig>) => setConfig((c) => ({ ...c, ...patch }));

  const save = async () => {
    setSaving(true);
    setNotice('');
    setError('');
    try {
      const res = await updateSocialAutomation({ kind: meta.kind, ...config });
      setConfig(res.automations[meta.kind]);
      onSaved(res.automations);
      setNotice('Saved.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card style={{ padding: '16px 18px' }} data-testid={`automation-${meta.kind}`}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
        <div style={{ fontWeight: 700, fontSize: 14 }}>{meta.title}</div>
        <Badge label={config.enabled ? 'On' : 'Off'} color={config.enabled ? 'green' : 'gray'} />
      </div>
      <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: '0 0 14px', lineHeight: 1.5 }}>{meta.blurb}</p>

      <div style={{ display: 'grid', gap: 12 }}>
        {error && <ErrorMsg message={error} />}
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: canEdit ? 'pointer' : 'default' }}>
          <input
            type="checkbox"
            checked={config.enabled}
            disabled={!canEdit}
            onChange={(e) => set({ enabled: e.target.checked })}
          />
          Enabled
        </label>

        {hint && !meta.eventDriven && <p style={{ margin: 0, fontSize: 12, color: 'var(--color-text-muted)' }} data-testid={`best-times-${meta.kind}`}>{hint}</p>}
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          {!meta.eventDriven && (
            <Input
              label="Post time (Maldives local)"
              id={`auto-${meta.kind}-time`}
              type="time"
              value={config.time}
              disabled={!canEdit}
              onChange={(v: string) => set({ time: v })}
              style={{ maxWidth: 160 }}
            />
          )}
          {meta.kind === 'stock' && (
            <>
              <Input
                label="Only after gone for (hours)"
                id={`auto-${meta.kind}-hours`}
                type="number"
                min={0}
                max={168}
                value={String(config.min_out_hours)}
                disabled={!canEdit}
                onChange={(v: string) => set({ min_out_hours: Math.max(0, Math.min(168, Number(v) || 0)) })}
                style={{ maxWidth: 160 }}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, minHeight: 44, cursor: canEdit ? 'pointer' : 'default' }}>
                <input
                  type="checkbox"
                  checked={config.featured_only}
                  disabled={!canEdit}
                  onChange={(e) => set({ featured_only: e.target.checked })}
                />
                Chef's picks only
              </label>
            </>
          )}
          {meta.kind === 'hours' && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, minHeight: 44, cursor: canEdit ? 'pointer' : 'default' }}>
              <input
                type="checkbox"
                checked={config.signage}
                disabled={!canEdit}
                onChange={(e) => set({ signage: e.target.checked })}
              />
              Also put it on the TV board
            </label>
          )}
          {meta.kind === 'new_item' && (
            <Input
              label="Counts as new for (days)"
              id={`auto-${meta.kind}-age`}
              type="number"
              min={1}
              max={90}
              value={String(config.max_age_days)}
              disabled={!canEdit}
              onChange={(v: string) => set({ max_age_days: Math.max(1, Math.min(90, Number(v) || 1)) })}
              style={{ maxWidth: 160 }}
            />
          )}
        </div>

        {(meta.kind === 'featured' || meta.kind === 'weekly') && (
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>Days</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {WEEKDAYS.map((label, day) => {
                const on = config.days.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    disabled={!canEdit}
                    aria-pressed={on}
                    onClick={() => set({ days: on ? config.days.filter((d) => d !== day) : [...config.days, day].sort() })}
                    style={{
                      minHeight: 36, padding: '0 12px', borderRadius: 999, cursor: canEdit ? 'pointer' : 'default', fontFamily: 'inherit', fontSize: 12,
                      fontWeight: on ? 700 : 500, border: on ? '1.5px solid var(--color-primary)' : '1px solid var(--color-border)',
                      background: on ? 'var(--color-warning-bg)' : 'var(--color-bg)', color: 'var(--color-text)',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>Channels</div>
          {options.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0 }}>No enabled channels to choose from.</p>
          ) : (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {options.map((c) => (
                <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: canEdit ? 'pointer' : 'default' }}>
                  <input
                    type="checkbox"
                    checked={config.channel_ids.includes(c.id)}
                    disabled={!canEdit}
                    onChange={(e) => set({
                      channel_ids: e.target.checked
                        ? [...config.channel_ids, c.id]
                        : config.channel_ids.filter((x) => x !== c.id),
                    })}
                  />
                  {PLATFORM_LABELS[c.platform] ?? c.platform} — {c.name}
                </label>
              ))}
            </div>
          )}
        </div>

        <div>
          <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
            {meta.kind === 'hours' ? 'Closure caption' : 'Caption template'}
            <span style={{ fontWeight: 400, color: 'var(--color-text-muted)' }}>
              {' '}— variables: {meta.variables}
            </span>
          </div>
          <textarea
            value={config.template}
            disabled={!canEdit}
            aria-label={`${meta.title} caption template`}
            onChange={(e) => set({ template: e.target.value })}
            rows={4}
            maxLength={2200}
            style={inputFont({
              width: '100%', padding: 10, borderRadius: 10, fontFamily: 'inherit', fontSize: 13,
              border: '1.5px solid var(--color-border)', background: 'var(--color-surface)',
              color: 'var(--color-text)', resize: 'vertical', boxSizing: 'border-box',
            })}
          />
        </div>
        {meta.kind === 'hours' && (
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
              Changed-hours caption
              <span style={{ fontWeight: 400, color: 'var(--color-text-muted)' }}>
                {' '}— variables: {'{hours} {ramadan} {link}'}
              </span>
            </div>
            <textarea
              value={config.template_hours}
              disabled={!canEdit}
              aria-label="Opening hours changed-hours caption template"
              onChange={(e) => set({ template_hours: e.target.value })}
              rows={3}
              maxLength={2200}
              style={inputFont({
                width: '100%', padding: 10, borderRadius: 10, fontFamily: 'inherit', fontSize: 13,
                border: '1.5px solid var(--color-border)', background: 'var(--color-surface)',
                color: 'var(--color-text)', resize: 'vertical', boxSizing: 'border-box',
              })}
            />
          </div>
        )}

        <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13, cursor: canEdit ? 'pointer' : 'default' }}>
          <input
            type="checkbox"
            checked={config.unattended}
            disabled={!canEdit}
            onChange={(e) => set({ unattended: e.target.checked })}
            style={{ marginTop: 2 }}
          />
          <span>
            Post without approval (unattended)
            <span style={{ display: 'block', fontSize: 12, color: 'var(--color-text-muted)' }}>
              Off = each post waits in the Posts tab for someone to approve. Turn on
              only after approved posts have run cleanly for a while.
            </span>
          </span>
        </label>

        {canEdit && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Btn onClick={() => { void save(); }} disabled={saving}>{saving ? 'Saving…' : `Save ${meta.title.toLowerCase()}`}</Btn>
            {notice && <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>{notice}</span>}
          </div>
        )}
      </div>
    </Card>
  );
}

const FORMAT_LABELS: Record<string, string> = {
  vertical: 'Vertical 9:16 (Reels · Stories · TikTok)',
  square: 'Square 1:1 (feed)',
  landscape: 'Landscape 16:9 (FB · Telegram)',
};

/** A clip's state in the screen's words. */
const VIDEO_STATUS: Record<string, string> = {
  queued: 'Waiting to render',
  processing: 'Rendering…',
  ready: 'Ready',
  failed: 'Failed',
};

function VideoStudio({ canGenerate }: { canGenerate: boolean }) {
  const [pick, setPick] = useState<MenuItemSelection | null>(null);
  const [loadedItemId, setLoadedItemId] = useState<number | null>(null);
  const [rendererAvailable, setRendererAvailable] = useState(true);
  const [hasPhotos, setHasPhotos] = useState(true);
  const [formats, setFormats] = useState<string[]>([]);
  const [renditions, setRenditions] = useState<SocialVideoRenditionRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Every clip made, whatever the dish (owner, 2026-11-15: the tab showed none until a dish was picked).
  const [all, setAll] = useState<Array<SocialVideoRenditionRow & { item_name: string }>>([]);
  const [watching, setWatching] = useState<{ title: string; url: string; poster: string | null } | null>(null);

  const loadAll = useCallback(async () => {
    try {
      setAll((await fetchAllSocialVideos()).data);
    } catch {
      // The list is a convenience: the picker below still works without it.
    }
  }, []);
  useEffect(() => { void loadAll(); }, [loadAll]);

  const load = async (id: number, quiet = false) => {
    if (!quiet) setBusy(true);
    setError('');
    try {
      const res = await fetchSocialVideos(id);
      setLoadedItemId(id);
      setRendererAvailable(res.renderer_available);
      setHasPhotos(res.has_photos);
      setFormats(res.formats);
      setRenditions(res.renditions);
      void loadAll();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // While a clip is waiting or rendering, look again by itself: nobody should have to tap Refresh.
  const waiting = all.some((r) => r.status === 'queued' || r.status === 'processing')
    || renditions.some((r) => r.status === 'queued' || r.status === 'processing');
  useEffect(() => {
    if (!waiting) return;
    return everyWhileVisible(() => {
      if (loadedItemId !== null) void load(loadedItemId, true); else void loadAll();
    }, 10000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, loadedItemId, loadAll]);

  const generate = async (format: string) => {
    if (loadedItemId === null) return;
    setBusy(true);
    setError('');
    try {
      await generateSocialVideo(loadedItemId, format);
      await load(loadedItemId);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'grid', gap: 12, maxWidth: 680 }}>
      {loadedItemId === null && all.length > 0 && (
        <Card style={{ padding: '16px 18px' }}>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 10 }}>Videos you have made</div>
          <div style={{ display: 'grid', gap: 10 }}>
            {all.map((r) => (
              <div key={r.id} data-testid="made-video" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '10px 12px', border: '1px solid var(--color-border)', borderRadius: 10 }}>
                {r.poster_url && <img src={r.poster_url} alt="" style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 8 }} />}
                <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, overflowWrap: 'anywhere' }}>{r.item_name}</div>
                  <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 2 }}>
                    {FORMAT_LABELS[r.format] ?? r.format} · {VIDEO_STATUS[r.status] ?? r.status}
                    {r.error_message && r.status === 'failed' ? `: ${r.error_message}` : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {r.status === 'ready' && r.url && (
                    <>
                      <Btn small variant="secondary" onClick={() => setWatching({ title: `${r.item_name} · ${FORMAT_LABELS[r.format] ?? r.format}`, url: r.url as string, poster: r.poster_url })}><Play size={14} aria-hidden /> Play</Btn>
                      <a href={r.url} download className="social-video-link"><Download size={14} aria-hidden /> Download</a>
                    </>
                  )}
                  <Btn small variant="secondary" onClick={() => { setPick(null); void load(r.item_id); }}>Open</Btn>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card style={{ padding: '16px 18px' }}>
        <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>{all.length > 0 ? 'Make a new video' : 'Item videos'}</div>
        <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: '0 0 12px', lineHeight: 1.5 }}>
          Builds a short silent clip from an item's real photos (slow zoom, crossfades,
          closing card with name and price). Renders run on their own background queue.
          Download the vertical format to upload to TikTok manually.
        </p>
        <ItemSearch
          kind="menu"
          value={pick}
          onChange={(sel) => {
            setPick(sel);
            if (sel) void load(sel.id); else setLoadedItemId(null);
          }}
          resultsPlacement="inline"
          browseByCategory
          placeholder="Search the menu for an item…"
        />
      </Card>

      {error && <ErrorMsg message={error} />}

      {loadedItemId !== null && (
        <Card style={{ padding: '16px 18px' }}>
          {!rendererAvailable && (
            <p style={{ fontSize: 13, color: 'var(--color-warning)', margin: '0 0 10px' }}>
              Video rendering is not enabled on this server — run{' '}
              <code>php artisan social:video-benchmark</code> on the host first.
            </p>
          )}
          {!hasPhotos && (
            <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: '0 0 10px' }}>
              This item has no usable photos. Videos are only built from real item photos.
            </p>
          )}

          <div style={{ display: 'grid', gap: 10 }}>
            {formats.map((format) => {
              const rendition = renditions.find((r) => r.format === format) ?? null;
              return (
                <div
                  key={format}
                  style={{
                    display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap',
                    padding: '10px 12px', border: '1px solid var(--color-border)', borderRadius: 10,
                  }}
                >
                  {rendition?.poster_url && (
                    <img src={rendition.poster_url} alt="" style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 8 }} />
                  )}
                  <div style={{ flex: '1 1 200px' }}>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>{FORMAT_LABELS[format] ?? format}</div>
                    {rendition && (
                      <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 2 }}>
                        {VIDEO_STATUS[rendition.status] ?? rendition.status}
                        {rendition.stale && ' · outdated (photos/price changed)'}
                        {rendition.bytes != null && ` · ${(rendition.bytes / 1048576).toFixed(1)} MB`}
                        {rendition.error_message && ` — ${rendition.error_message}`}
                      </div>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {rendition?.status === 'ready' && rendition.url && (
                      <>
                        <Btn small variant="secondary" onClick={() => setWatching({ title: FORMAT_LABELS[format] ?? format, url: rendition.url as string, poster: rendition.poster_url })}><Play size={14} aria-hidden /> Play</Btn>
                        <a href={rendition.url} download className="social-video-link"><Download size={14} aria-hidden /> Download</a>
                      </>
                    )}
                    {canGenerate && (
                      <Btn
                        small
                        variant="secondary"
                        disabled={busy || !rendererAvailable || !hasPhotos || rendition?.status === 'processing' || rendition?.status === 'queued'}
                        onClick={() => { void generate(format); }}
                      >
                        {rendition?.status === 'processing' || rendition?.status === 'queued'
                          ? 'Rendering…'
                          : rendition?.status === 'ready'
                            ? (rendition.stale ? 'Re-generate' : 'Up to date')
                            : 'Generate'}
                      </Btn>
                    )}
                    {canGenerate && rendition?.status === 'ready' && (
                      <Btn
                        small
                        variant="danger-outline"
                        disabled={busy}
                        onClick={() => { void (async () => { await deleteSocialVideo(rendition.id); await load(loadedItemId); })(); }}
                      >
                        Delete
                      </Btn>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Btn small variant="secondary" disabled={busy} onClick={() => { void load(loadedItemId); }}>Refresh status</Btn>
            <Btn small variant="secondary" onClick={() => { setPick(null); setLoadedItemId(null); void loadAll(); }}>All videos</Btn>
          </div>
        </Card>
      )}

      {watching && (
        <Modal title={watching.title} onClose={() => setWatching(null)} maxWidth={520}>
          <video
            src={watching.url}
            poster={watching.poster ?? undefined}
            controls
            autoPlay
            loop
            muted
            playsInline
            style={{ display: 'block', width: '100%', maxHeight: '70vh', borderRadius: 10, background: 'var(--color-backdrop)' }}
          />
          <ModalActions>
            <Btn variant="secondary" onClick={() => setWatching(null)}>Close</Btn>
            <a href={watching.url} download className="social-video-link"><Download size={14} aria-hidden /> Download</a>
          </ModalActions>
        </Modal>
      )}
    </div>
  );
}

function ChannelList({ channels, metaAvailable, metaError, onDismissError, onEdit, onChanged }: {
  channels: SocialChannelRow[];
  metaAvailable: boolean;
  metaError: string | null;
  onDismissError: () => void;
  onEdit: (c: SocialChannelRow) => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  const errorBanner = metaError && (
    <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
      <ErrorMsg message={`Facebook connect failed: ${metaError}`} />
      <Btn small variant="secondary" onClick={onDismissError}>Dismiss</Btn>
    </div>
  );

  const act = async (fn: () => Promise<unknown>, doneMsg: string) => {
    setBusy(true);
    setNotice('');
    try { await fn(); setNotice(doneMsg); onChanged(); } catch (e) { setNotice((e as Error).message); }
    finally { setBusy(false); }
  };

  /**
   * A test post is a real delivery on the queue. Rather than "check the
   * Posts tab" (where test posts are now hidden by default), watch it for
   * a short while and say here whether the platform took it.
   */
  const runTest = async (c: SocialChannelRow) => {
    setBusy(true);
    setNotice(`Sending a test post to ${c.name}…`);
    try {
      const { post_id } = await testSocialChannel(c.id);
      const outcome = await waitForTestOutcome(post_id);
      setNotice(outcome);
      onChanged();
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (channels.length === 0) {
    return (
      <div style={{ display: 'grid', gap: 12 }}>
        {errorBanner}
        <Card style={{ padding: 24, textAlign: 'center', color: 'var(--color-text-muted)', fontSize: 13 }}>
          No channels connected yet.
          {metaAvailable && ' Use "Connect with Facebook" below to add the Page and its Instagram account in one go.'}
        </Card>
      </div>
    );
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {errorBanner}
      {notice && <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: 0 }}>{notice}</p>}
      {channels.map((c) => (
        <Card key={c.id} style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 200px' }}>
              <div style={{ fontWeight: 700, fontSize: 14 }}>
                {PLATFORM_LABELS[c.platform] ?? c.platform} — {c.name}
              </div>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 2 }}>
                {Object.entries(c.credential_summary).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'no credentials'}
                {c.last_published_at && ` · last post ${new Date(c.last_published_at).toLocaleString()}`}
              </div>
            </div>
            <Badge label={c.is_enabled ? 'Enabled' : 'Disabled'} color={c.is_enabled ? 'green' : 'gray'} />
            {c.is_test_channel && <Badge label="Test channel" color="orange" />}
            {c.dry_run && <Badge label="Dry run" color="gray" />}
            {c.recent_failures > 0 && <Badge label={`${c.recent_failures} recent failures`} color="red" />}
            <ChannelHealthBadge channel={c} />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {metaAvailable && ['facebook', 'instagram'].includes(c.platform) && (
                <ConnectWithFacebookButton label="Reconnect" small />
              )}
              <Btn small variant="secondary" disabled={busy} onClick={() => onEdit(c)}>Edit</Btn>
              <Btn
                small
                variant="secondary"
                disabled={busy || !c.has_credentials}
                title="Ask the platform whether the credentials still work"
                onClick={() => { void act(() => checkSocialChannel(c.id), `Checked ${c.name}.`); }}
              >
                Check now
              </Btn>
              <Btn
                small
                variant="secondary"
                disabled={busy || !c.is_enabled}
                onClick={() => { void runTest(c); }}
              >
                Test post
              </Btn>
              <Btn
                small
                variant="danger"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(`Disconnect ${c.name}? Its credentials are removed immediately.`)) {
                    void act(() => deleteSocialChannel(c.id), 'Channel disconnected.');
                  }
                }}
              >
                Disconnect
              </Btn>
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}

/**
 * The last health check, as a badge: green "Connected", amber "Token
 * expires in N days", red with the platform's reason. Nothing until the
 * daily check (or "Check now") has run once.
 */
/** Sends the browser to Facebook's login dialog; the page comes back with ?meta_connect=STATE. */
function ConnectWithFacebookButton({ label, small }: { label: string; small?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      const { redirect_url } = await startMetaConnect();
      navigateTo(redirect_url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <>
      <Btn small={small} disabled={busy} onClick={() => { void go(); }} title="Log in to Facebook and pick the Page">
        {busy ? 'Opening Facebook…' : label}
      </Btn>
      {error && <span style={{ fontSize: 12, color: 'var(--color-danger)' }}>{error}</span>}
    </>
  );
}

/**
 * After Facebook: which Page (and its Instagram account) to connect. A
 * Page already connected is offered as a reconnect, which swaps the token
 * in place.
 */
function MetaPagesModal({ state, onClose, onSaved }: { state: string; onClose: () => void; onSaved: () => void }) {
  const [pages, setPages] = useState<MetaPendingPage[] | null>(null);
  const [pageId, setPageId] = useState('');
  const [facebook, setFacebook] = useState(true);
  const [instagram, setInstagram] = useState(true);
  const [isTest, setIsTest] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetchMetaPending(state)
      .then((res) => {
        setPages(res.pages);
        setPageId(res.pages[0]?.page_id ?? '');
      })
      .catch((e: Error) => { setError(e.message); setPages([]); });
  }, [state]);

  const page = (pages ?? []).find((p) => p.page_id === pageId) ?? null;

  const finish = async () => {
    if (!page) return;
    setSaving(true);
    setError('');
    try {
      await finishMetaConnect({ state, page_id: page.page_id, facebook, instagram: instagram && page.instagram !== null, is_test_channel: isTest });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Connect with Facebook"
      onClose={onClose}
      maxWidth={480}
      footer={(
        <ModalActions>
          <Btn variant="secondary" onClick={onClose} disabled={saving}>Cancel</Btn>
          <Btn disabled={saving || !page || (!facebook && !(instagram && page.instagram))} onClick={() => { void finish(); }}>
            {saving ? 'Connecting…' : 'Connect'}
          </Btn>
        </ModalActions>
      )}
    >
      {pages === null ? <Spinner /> : (
        <div style={{ display: 'grid', gap: 12 }}>
          {error && <ErrorMsg message={error} />}
          {pages.length === 0 && !error && (
            <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0 }}>That login manages no Pages.</p>
          )}
          {pages.length > 1 && (
            <Select
              label="Page"
              aria-label="Page"
              options={pages.map((p) => ({ value: p.page_id, label: p.name }))}
              value={pageId}
              onChange={setPageId}
            />
          )}
          {page && (
            <>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox" checked={facebook} onChange={(e) => setFacebook(e.target.checked)} />
                Facebook Page — {page.name}{page.already.facebook && ' (already connected: token will be refreshed)'}
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: page.instagram ? 'pointer' : 'default', opacity: page.instagram ? 1 : 0.6 }}>
                <input type="checkbox" checked={instagram && page.instagram !== null} disabled={!page.instagram} onChange={(e) => setInstagram(e.target.checked)} />
                {page.instagram
                  ? <>Instagram — @{page.instagram.username || page.instagram.ig_user_id}{page.already.instagram && ' (already connected: token will be refreshed)'}</>
                  : 'Instagram — no business account is linked to this Page'}
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox" checked={isTest} onChange={(e) => setIsTest(e.target.checked)} />
                Test channel (a non-production server may only post to test channels)
              </label>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

function ChannelHealthBadge({ channel }: { channel: SocialChannelRow }) {
  const h = channel.health;
  if (!h) return null;
  const when = new Date(h.checked_at).toLocaleString();
  let color: 'green' | 'orange' | 'red' = 'green';
  let label: string;
  if (h.status === 'error') {
    color = 'red';
    label = `Not working: ${h.message}`;
  } else if (h.status === 'warning') {
    color = 'orange';
    const days = h.token_days_left;
    label = days === null ? h.message : days <= 0 ? 'Token expired' : `Token expires in ${days} day${days === 1 ? '' : 's'}`;
  } else {
    const expiry = h.token_days_left === null ? '' : ` · token ${h.token_days_left} days left`;
    label = `Connected${h.account_label ? ` as ${h.account_label}` : ''}${expiry}`;
  }
  const palette = {
    green: { bg: 'var(--color-success-bg)', text: 'var(--color-success-strong)' },
    orange: { bg: 'var(--color-warning-bg)', text: 'var(--color-warning-strong)' },
    red: { bg: 'var(--color-danger-bg)', text: 'var(--color-danger-strong)' },
  }[color];
  return (
    <span
      data-testid="channel-health"
      data-status={h.status}
      title={`${h.message} Checked ${when}.`}
      style={{
        display: 'inline-block', padding: '0.15rem 0.5rem', borderRadius: 9999,
        fontSize: '0.72rem', fontWeight: 700, background: palette.bg, color: palette.text,
        border: '1px solid var(--color-border)', maxWidth: 360, overflowWrap: 'anywhere',
      }}
    >
      {label}
    </span>
  );
}

/** Poll a test post for up to ~20 s and describe how its one delivery ended. */
export async function waitForTestOutcome(
  postId: number,
  opts: { attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<string> {
  const attempts = opts.attempts ?? 10;
  const delayMs = opts.delayMs ?? 2000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; i < attempts; i++) {
    const { post } = await fetchSocialPost(postId);
    const d = post.deliveries[0];
    if (d?.status === 'published') {
      return `Test post published${d.permalink ? ` — ${d.permalink}` : '.'}`;
    }
    if (d && ['failed', 'skipped', 'unknown', 'cancelled'].includes(d.status)) {
      return `Test post ${d.status}${d.error_message ? `: ${d.error_message}` : '.'}`;
    }
    if (i < attempts - 1) await sleep(delayMs);
  }
  return 'Test post is still queued — is the queue worker running? It will show under Posts (tick "Show test posts").';
}

function ChannelModal({ channel, platforms, onClose, onSaved }: {
  channel: SocialChannelRow | null;
  platforms: Record<string, SocialPlatformCaps>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const platformKeys = Object.keys(platforms);
  const [platform, setPlatform] = useState(channel?.platform ?? platformKeys[0] ?? 'facebook');
  const [name, setName] = useState(channel?.name ?? '');
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [isEnabled, setIsEnabled] = useState(channel?.is_enabled ?? false);
  const [isTest, setIsTest] = useState(channel?.is_test_channel ?? false);
  const [dryRun, setDryRun] = useState(channel?.dry_run ?? false);
  const [language, setLanguage] = useState<'both' | 'en' | 'dv'>(channel?.language ?? 'both');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const credKeys = platforms[platform]?.credentials ?? [];
  const credsFilled = credKeys.every((k) => (creds[k] ?? '').trim() !== '');

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      if (channel) {
        await updateSocialChannel(channel.id, {
          name,
          is_enabled: isEnabled,
          is_test_channel: isTest,
          dry_run: dryRun,
          language,
          // Rotation is all-or-nothing: only send credentials when every
          // key is (re-)entered, otherwise keep the stored ones.
          ...(credsFilled ? { credentials: creds } : {}),
        });
      } else {
        await createSocialChannel({
          platform, name, credentials: creds, is_enabled: isEnabled, is_test_channel: isTest, dry_run: dryRun, language,
        });
      }
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={channel ? `Edit ${channel.name}` : 'Connect channel'}
      onClose={onClose}
      maxWidth={480}
      footer={(
        <ModalActions>
          <Btn variant="secondary" onClick={onClose} disabled={saving}>Cancel</Btn>
          <Btn
            onClick={() => { void save(); }}
            disabled={saving || name.trim() === '' || (!channel && !credsFilled)}
          >
            {saving ? 'Saving…' : 'Save'}
          </Btn>
        </ModalActions>
      )}
    >
      <div style={{ display: 'grid', gap: 12 }}>
        {error && <ErrorMsg message={error} />}
        {!channel && (
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>Platform</div>
            <select
              value={platform}
              onChange={(e) => { setPlatform(e.target.value); setCreds({}); }}
              style={inputFont({
                width: '100%', minHeight: 44, padding: '0 10px', borderRadius: 10, fontSize: 13,
                border: '1.5px solid var(--color-border)', background: 'var(--color-surface)',
                color: 'var(--color-text)', cursor: 'pointer',
              })}
            >
              {platformKeys.map((p) => (
                <option key={p} value={p}>{PLATFORM_LABELS[p] ?? p}</option>
              ))}
            </select>
          </div>
        )}
        <Input label="Display name" value={name} onChange={(v: string) => setName(v)} placeholder="e.g. Main Facebook Page" />

        <div>
          <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
            Credentials {channel && <span style={{ fontWeight: 400, color: 'var(--color-text-muted)' }}>(leave blank to keep current — stored values are never shown)</span>}
          </div>
          <div style={{ display: 'grid', gap: 8 }}>
            {credKeys.map((key) => (
              <Input
                key={key}
                label={key}
                type="password"
                value={creds[key] ?? ''}
                onChange={(v: string) => setCreds((c) => ({ ...c, [key]: v }))}
                placeholder={channel?.credential_summary[key] ?? ''}
                autoComplete="off"
              />
            ))}
          </div>
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
          <input type="checkbox" checked={isEnabled} onChange={(e) => setIsEnabled(e.target.checked)} />
          Enabled (posts can be sent to this channel)
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
          <input type="checkbox" checked={isTest} onChange={(e) => setIsTest(e.target.checked)} />
          Test channel (a non-production server may only post to test channels)
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
          <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
          Dry run (record what would be posted, send nothing — for rehearsing automations)
        </label>
        <Select
          label="Language"
          aria-label="Language"
          options={LANGUAGE_OPTIONS}
          value={language}
          onChange={(v) => setLanguage(v as 'both' | 'en' | 'dv')}
        />
      </div>
    </Modal>
  );
}
