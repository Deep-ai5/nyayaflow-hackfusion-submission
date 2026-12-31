import React, { useEffect, useRef, useState } from 'react';
import {
  MapPin,
  Megaphone,
  MessageSquare,
  Plus,
  Search,
  Send,
  ThumbsUp,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type { AuthUser, ForumCategory, ForumPost } from '../../../Other_Files/shared/types';

const PAGE_SIZE = 25;
const initialQuery = { category: 'ALL', taluka: 'ALL', q: '', offset: 0 };
type ForumQuery = typeof initialQuery;

const TALUKAS = [
  'Nanded',
  'Ardhapur',
  'Mudkhed',
  'Bhokar',
  'Umri',
  'Dharmabad',
  'Biloli',
  'Naigaon',
  'Loha',
  'Kandhar',
  'Mukhed',
  'Degloor',
  'Hadgaon',
  'Himayatnagar',
  'Kinwat',
  'Mahur',
];

const CATEGORY_META: Record<
  ForumCategory,
  { label: string; pillClass: string }
> = {
  AWARENESS: {
    label: 'Awareness',
    pillClass: 'bg-[#DDF1E5] text-[#1C7A4C]',
  },
  THOUGHTS: {
    label: 'Open Thoughts',
    pillClass: 'bg-[#F4F3F0] text-[#1E1E1C]',
  },
  CIVIC_IDEA: {
    label: 'Civic Idea',
    pillClass: 'bg-[#E8F1FA] text-[#245E92]',
  },
  ALERT: {
    label: 'Community Alert',
    pillClass: 'bg-[#FDF0DA] text-[#7A4F08]',
  },
  FEEDBACK: {
    label: 'Public Feedback',
    pillClass: 'bg-[#FBE7E1] text-[#B23A1E]',
  },
};

const CATEGORIES: ForumCategory[] = [
  'AWARENESS',
  'THOUGHTS',
  'CIVIC_IDEA',
  'ALERT',
  'FEEDBACK',
];

function initialsOf(name: string): string {
  return (
    name
      .split(' ')
      .map((p) => p[0])
      .filter(Boolean)
      .slice(0, 2)
      .join('')
      .toUpperCase() || 'NC'
  );
}

function formatDateShort(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return iso.slice(0, 10);
  }
}

interface CommunityForumProps {
  authUser: AuthUser | null;
}

export const CommunityForum: React.FC<CommunityForumProps> = ({ authUser }) => {
  const [query, setQuery] = useState(initialQuery);
  const [result, setResult] = useState<{
    query: ForumQuery;
    items: ForumPost[];
    total: number;
    error?: string;
  }>();
  const filterBar = useRef<HTMLElement>(null);
  const page = result?.query === query ? result : undefined;
  const { category: categoryFilter, taluka: talukaFilter, q: searchQuery, offset } = query;
  const filter = (values: Partial<ForumQuery>) => setQuery({ ...query, ...values, offset: 0 });
  const goTo = (offset: number) => {
    setQuery({ ...query, offset });
    filterBar.current?.scrollIntoView({ block: 'start' });
  };
  const [publishError, setPublishError] = useState<string | null>(null);
  const errorMsg = publishError || page?.error;

  const [composerOpen, setComposerOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [category, setCategory] = useState<ForumCategory>('AWARENESS');
  const [taluka, setTaluka] = useState<string>('Nanded');
  const [submitting, setSubmitting] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [expandedComments, setExpandedComments] = useState<Record<string, boolean>>({});
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [commentBusyId, setCommentBusyId] = useState<string | null>(null);
  const [upvoteBusyId, setUpvoteBusyId] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.listForumPosts({ ...query, limit: PAGE_SIZE });
        if (!current) return;
        if (query.offset && query.offset >= res.total) {
          const lastOffset = Math.max(0, Math.ceil(res.total / PAGE_SIZE) - 1) * PAGE_SIZE;
          setQuery(prev => prev === query ? { ...prev, offset: lastOffset } : prev);
          return;
        }
        setResult({ query, items: res.items, total: res.total });
      } catch (err) {
        if (!current) return;
        setResult({
          query,
          items: [],
          total: 0,
          error: err instanceof Error ? err.message : 'Unable to load community forum.',
        });
      }
    }, query.q.trim() ? 220 : 0);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  // Votes and replies can finish in either order. Merge only the fields each changed.
  const updatePost = (postId: string, changes: Partial<ForumPost>) => {
    setResult(prev => prev?.query === query ? {
      ...prev,
      error: undefined,
      items: prev.items.map(post => post.id === postId ? { ...post, ...changes } : post),
    } : prev);
    // A different page may have loaded the same post before the write completed.
    setQuery(current => current === query ? current : { ...current });
  };

  const setPostError = (error: string) => {
    setResult(prev => prev?.query === query ? { ...prev, error } : prev);
  };

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !title.trim() || !body.trim()) return;
    setSubmitting(true);
    setPublishError(null);
    setSuccessMsg(null);
    try {
      await api.createForumPost({
        title: title.trim(),
        body: body.trim(),
        category,
        taluka,
      });
      setQuery(current => ({ ...current, offset: current === query ? 0 : current.offset }));
      setTitle('');
      setBody('');
      setComposerOpen(false);
      setSuccessMsg('Your post is live in the Community Forum.');
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : 'Could not publish post.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleUpvote = async (postId: string) => {
    if (upvoteBusyId) return;
    setUpvoteBusyId(postId);
    try {
      const { post } = await api.toggleForumUpvote(postId);
      updatePost(postId, { upvotes: post.upvotes, upvoted_by: post.upvoted_by });
    } catch (err) {
      setPostError(err instanceof Error ? err.message : 'Could not update support count.');
    } finally {
      setUpvoteBusyId(null);
    }
  };

  const handleAddComment = async (postId: string) => {
    const draft = (commentDrafts[postId] || '').trim();
    if (draft.length < 2 || commentBusyId) return;
    setCommentBusyId(postId);
    try {
      const { post } = await api.addForumComment(postId, draft);
      updatePost(postId, { comments: post.comments });
      setCommentDrafts(prev => prev[postId] === commentDrafts[postId] ? { ...prev, [postId]: '' } : prev);
    } catch (err) {
      setPostError(err instanceof Error ? err.message : 'Could not post comment.');
    } finally {
      setCommentBusyId(null);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      {/* Page bar: hint left, primary action right */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-[260px] space-y-1">
          <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-dim">
            <Megaphone className="size-3.5 text-highlight" aria-hidden="true" />
            <span>Nanded Citizen Voice &amp; Awareness Space</span>
          </div>
          <p className="text-[13.5px] text-dim leading-relaxed">
            Share civic thoughts, spread local awareness, propose ward improvements, and support fellow citizens.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setComposerOpen((v) => !v);
            setSuccessMsg(null);
            setPublishError(null);
          }}
          disabled={submitting}
          className="tactile-btn-primary h-11 pl-2 pr-5 inline-flex items-center gap-2 text-[14px]"
        >
          <span className="grid size-7 place-items-center rounded-full bg-highlight text-foreground">
            {composerOpen ? (
              <X className="size-4" aria-hidden="true" />
            ) : (
              <Plus className="size-4" aria-hidden="true" />
            )}
          </span>
          <span>{composerOpen ? 'Close composer' : 'Share thought or awareness'}</span>
        </button>
      </div>

      {successMsg && (
        <div
          role="status"
          className="rounded-2xl bg-success-tint px-4 py-3 text-xs font-semibold text-success-ink flex items-center justify-between gap-3"
        >
          <span>
            {successMsg}
            {(categoryFilter !== 'ALL' || talukaFilter !== 'ALL' || searchQuery.trim() || offset > 0) && (
              <button
                type="button"
                onClick={() => setQuery({ ...initialQuery })}
                className="ml-2 underline underline-offset-2"
              >
                Show latest posts
              </button>
            )}
          </span>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="text-xs underline underline-offset-2"
          >
            Dismiss
          </button>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="rounded-2xl bg-danger-tint px-4 py-3 text-xs font-semibold text-danger-ink"
        >
          {errorMsg}
        </div>
      )}

      {/* Post Composer Card */}
      {composerOpen && (
        <section className="tactile-panel p-5 sm:p-6 space-y-4">
          <div className="space-y-0.5">
            <h2 className="text-[17px] font-semibold text-foreground">
              Start a community discussion
            </h2>
            <p className="text-[12.5px] text-dim">
              Posting as <strong className="text-foreground">{authUser?.full_name ?? 'Citizen'}</strong>. Avoid sharing personal phone numbers or private IDs.
            </p>
          </div>

          <form onSubmit={handlePublish} className="space-y-4">
            <div className="space-y-1.5">
              <span className="text-[12.5px] font-semibold text-dim">Topic</span>
              <div className="flex flex-wrap gap-1.5">
                {CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    disabled={submitting}
                    onClick={() => setCategory(cat)}
                    className={`h-8 px-3.5 rounded-full text-xs font-semibold transition-colors ${
                      category === cat
                        ? 'bg-[#1E1E1C] text-white'
                        : 'bg-column text-foreground hover:bg-[#EAE7E0]'
                    }`}
                  >
                    {CATEGORY_META[cat].label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="sm:col-span-2 block space-y-1.5">
                <span className="text-[12.5px] font-semibold text-dim">Headline</span>
                <input
                  type="text"
                  required
                  minLength={4}
                  maxLength={140}
                  disabled={submitting}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Clean drinking water awareness drive in Vazirabad"
                  className="tactile-input w-full h-10 px-3.5 text-[14px]"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-[12.5px] font-semibold text-dim">Taluka / Area</span>
                <select
                  disabled={submitting}
                  value={taluka}
                  onChange={(e) => setTaluka(e.target.value)}
                  aria-label="Taluka"
                  className="tactile-input w-full h-10 px-3.5 text-[14px]"
                >
                  {TALUKAS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="block space-y-1.5">
              <span className="text-[12.5px] font-semibold text-dim">Your thoughts or awareness message</span>
              <textarea
                required
                minLength={8}
                maxLength={2000}
                rows={4}
                disabled={submitting}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Share helpful local awareness, constructive feedback, or community suggestions in English, Hindi, or Marathi..."
                className="tactile-input w-full p-3.5 text-[14px] leading-relaxed"
              />
            </label>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setComposerOpen(false);
                  setPublishError(null);
                }}
                className="tactile-btn-secondary h-10 px-4 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="tactile-btn-primary h-10 px-5 text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <Send className="size-3.5" aria-hidden="true" />
                <span>{submitting ? 'Publishing...' : 'Publish to Forum'}</span>
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Filter & Search Bar */}
      <section ref={filterBar} className="tactile-panel p-4 space-y-3 scroll-mt-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search
              className="size-4 text-dim absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => filter({ q: e.target.value })}
              placeholder="Search thoughts, awareness drives, or talukas..."
              aria-label="Search forum posts"
              className="tactile-input w-full h-10 pl-10 pr-3.5 text-[13.5px]"
            />
          </div>

          <select
            value={talukaFilter}
            onChange={(e) => filter({ taluka: e.target.value })}
            aria-label="Filter by taluka"
            className="tactile-input h-10 px-3.5 text-[13.5px] min-w-[140px]"
          >
            <option value="ALL">All Talukas</option>
            {TALUKAS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>

        <div className="flex gap-1.5 overflow-x-auto [scrollbar-width:none] pb-0.5">
          <button
            type="button"
            onClick={() => filter({ category: 'ALL' })}
            className={`h-8 shrink-0 px-3.5 rounded-full text-xs font-semibold transition-colors ${
              categoryFilter === 'ALL'
                ? 'bg-[#1E1E1C] text-white'
                : 'bg-column text-foreground hover:bg-[#EAE7E0]'
            }`}
          >
            All Topics{categoryFilter === 'ALL' && page && !page.error ? ` (${page.total})` : ''}
          </button>
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => filter({ category: cat })}
              className={`h-8 shrink-0 px-3.5 rounded-full text-xs font-semibold transition-colors ${
                categoryFilter === cat
                  ? 'bg-[#1E1E1C] text-white'
                  : 'bg-column text-foreground hover:bg-[#EAE7E0]'
              }`}
            >
              {CATEGORY_META[cat].label}
            </button>
          ))}
        </div>
      </section>

      {/* Posts Feed */}
      {!page ? (
        <div role="status" className="tactile-panel p-8 text-center text-sm text-dim">
          Loading community forum posts...
        </div>
      ) : page.error && !page.items.length ? (
        <button type="button" onClick={() => setQuery({ ...query })} className="tactile-btn-secondary h-10 px-4 text-xs">
          Retry loading posts
        </button>
      ) : page.items.length === 0 ? (
        <div className="tactile-panel p-8 text-center space-y-3">
          <p className="text-sm text-dim">
            No forum posts match your current filter. Be the first to share a thought or awareness note.
          </p>
          <button
            type="button"
            disabled={submitting}
            onClick={() => setComposerOpen(true)}
            className="tactile-btn-primary h-10 px-5 text-xs"
          >
            Share a post
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {page.items.map((post) => {
            const catMeta = CATEGORY_META[post.category] ?? CATEGORY_META.THOUGHTS;
            const hasUpvoted = Boolean(authUser && post.upvoted_by.includes(authUser.user_id));
            const isCommentsOpen = Boolean(expandedComments[post.id]);
            return (
              <article key={post.id} className="tactile-panel p-5 space-y-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-highlight text-[11px] font-bold text-foreground">
                      {initialsOf(post.author_name)}
                    </span>
                    <div className="min-w-0 leading-tight">
                      <div className="text-[13.5px] font-semibold text-foreground truncate">
                        {post.author_name}
                      </div>
                      <div className="text-[11.5px] text-dim flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-0.5">
                          <MapPin className="size-3" aria-hidden="true" />
                          {post.taluka}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{formatDateShort(post.created_at)}</span>
                      </div>
                    </div>
                  </div>

                  <span
                    className={`inline-flex h-6 items-center rounded-full px-2.5 text-[11.5px] font-semibold ${catMeta.pillClass}`}
                  >
                    {catMeta.label}
                  </span>
                </div>

                <div className="space-y-1.5">
                  <h3 className="text-[16px] font-semibold text-foreground leading-snug">
                    {post.title}
                  </h3>
                  <p className="text-[14px] text-dim leading-relaxed whitespace-pre-wrap break-words">
                    {post.body}
                  </p>
                </div>

                <div className="pt-2 border-t border-border flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={upvoteBusyId !== null}
                    onClick={() => void handleToggleUpvote(post.id)}
                    aria-pressed={hasUpvoted}
                    className={`h-8 px-3.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                      hasUpvoted
                        ? 'bg-[#1E1E1C] text-white'
                        : 'bg-column text-foreground hover:bg-[#EAE7E0]'
                    }`}
                  >
                    <ThumbsUp className="size-3.5" aria-hidden="true" />
                    <span>Support ({post.upvotes})</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setExpandedComments((prev) => ({ ...prev, [post.id]: !prev[post.id] }))
                    }
                    aria-expanded={isCommentsOpen}
                    className="h-8 px-3.5 rounded-full text-xs font-semibold bg-column text-foreground hover:bg-[#EAE7E0] inline-flex items-center gap-1.5"
                  >
                    <MessageSquare className="size-3.5" aria-hidden="true" />
                    <span>
                      Comments ({post.comments.length})
                    </span>
                  </button>
                </div>

                {isCommentsOpen && (
                  <div className="rounded-2xl bg-column p-3.5 space-y-3">
                    {post.comments.length === 0 ? (
                      <p className="text-xs text-dim">
                        No replies yet. Add a constructive thought below.
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        {post.comments.map((c) => (
                          <div key={c.id} className="rounded-xl bg-white p-3 space-y-1">
                            <div className="flex items-center justify-between gap-2 text-[11.5px]">
                              <span className="font-semibold text-foreground">{c.author_name}</span>
                              <span className="text-faint">{formatDateShort(c.created_at)}</span>
                            </div>
                            <p className="text-[13px] text-dim leading-snug break-words">{c.body}</p>
                          </div>
                        ))}
                      </div>
                    )}

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleAddComment(post.id);
                      }}
                      className="flex items-center gap-2"
                    >
                      <input
                        type="text"
                        value={commentDrafts[post.id] || ''}
                        onChange={(e) =>
                          setCommentDrafts((prev) => ({ ...prev, [post.id]: e.target.value }))
                        }
                        placeholder="Write a reply..."
                        aria-label={`Reply to ${post.title}`}
                        className="tactile-input flex-1 h-9 px-3.5 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={
                          commentBusyId !== null ||
                          (commentDrafts[post.id] || '').trim().length < 2
                        }
                        className="tactile-btn-primary h-9 px-3.5 text-xs inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <Send className="size-3.5" aria-hidden="true" />
                        <span>Reply</span>
                      </button>
                    </form>
                  </div>
                )}
              </article>
            );
          })}
          {page.total > PAGE_SIZE && (
            <nav aria-label="Forum pages" className="flex flex-wrap items-center justify-between gap-2 text-xs text-dim">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => goTo(offset - PAGE_SIZE)}
                className="tactile-btn-secondary rounded-full px-3 py-2 disabled:opacity-50"
              >
                Previous
              </button>
              <span className="tabular-nums">
                {offset + 1}–{offset + page.items.length} of {page.total} posts
              </span>
              <button
                type="button"
                disabled={offset + PAGE_SIZE >= page.total}
                onClick={() => goTo(offset + PAGE_SIZE)}
                className="tactile-btn-secondary rounded-full px-3 py-2 disabled:opacity-50"
              >
                Next
              </button>
            </nav>
          )}
        </div>
      )}
    </div>
  );
};
