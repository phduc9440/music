import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import { useNavigate } from '../../routes/useTransitionNavigate';
import MarkdownEditor from '../../components/forum/MarkdownEditor';
import ScorePicker from '../../components/forum/ScorePicker';
import { BackLink, Icon } from '../../components/ui';
import { forumApi } from '../../services';
import type { ForumCategory } from '../../types';
import { FORUM_TITLE_MAX, FORUM_TITLE_MIN } from '../../types';
import { getErrorMessage } from '../../utils/score';
import { t } from '../../i18n/core';
import '../../components/scores/scores.css';
import './forum.css';

/** /forum/new (đặt chủ đề) và /forum/threads/:id/edit (sửa chủ đề của mình). */
export default function ForumCompose() {
  const { id } = useParams();
  const editing = Boolean(id);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [categories, setCategories] = useState<ForumCategory[]>([]);
  const [categoryId, setCategoryId] = useState(params.get('category') ?? '');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [score, setScore] = useState<{ id: string; title: string } | null>(null);
  const [loaded, setLoaded] = useState(!editing);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    forumApi
      .categories()
      .then((res) => {
        setCategories(res.data.result);
        setCategoryId((current) => current || (editing ? '' : (res.data.result[0]?.id ?? '')));
      })
      .catch(() => toast.error(t('forum.loadFailed')));
  }, [editing]);

  useEffect(() => {
    if (!id) return;
    forumApi
      .thread(id)
      .then((res) => {
        const th = res.data.result.thread;
        if (!th.mine) {
          navigate(`/forum/threads/${id}`, { replace: true });
          return;
        }
        setCategoryId(th.categoryId);
        setTitle(th.title);
        setBody(th.body ?? '');
        setScore(th.score);
        setLoaded(true);
      })
      .catch((err) => {
        toast.error(getErrorMessage(err, t('forum.loadFailed')));
        navigate('/forum', { replace: true });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ nạp bài khi đổi id, không nạp lại khi navigate/t đổi tham chiếu
  }, [id]);

  const titleOk = title.trim().length >= FORUM_TITLE_MIN && title.trim().length <= FORUM_TITLE_MAX;
  const valid = titleOk && body.trim().length > 0 && (editing || categoryId !== '');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError('');
    try {
      const payload = { categoryId, title, body, scoreId: score?.id ?? null };
      const res = editing && id ? await forumApi.updateThread(id, payload) : await forumApi.createThread(payload);
      navigate(`/forum/threads/${res.data.result.id}`);
    } catch (err) {
      setError(getErrorMessage(err, t('forum.compose.failed')));
      setBusy(false);
    }
  };

  const category = categories.find((c) => c.id === categoryId);
  const backTo = editing && id ? `/forum/threads/${id}` : '/forum';
  const steps = editing ? 3 : 4;
  const step = (n: number) => (editing ? n - 1 : n);

  return (
    <div className="sc-page">
      <div className="sc-backbar">
        <BackLink label={t('forum.title')} to={backTo} />
      </div>
      <main className="sc-container fm-compose-page">
        <header className="sc-lib-head sc-lib-hero fm-compose-hero">
          <div>
            <h1>{t(editing ? 'forum.compose.editTitle' : 'forum.compose.newTitle')}</h1>
            <p>{t(editing ? 'forum.compose.editSubtitle' : 'forum.compose.subtitle')}</p>
          </div>
        </header>

        {!loaded ? (
          <div className="fm-row fm-row--skeleton" aria-hidden="true" />
        ) : (
          <div className="fm-compose-layout">
            <form className="fm-compose fm-compose-card" onSubmit={submit}>
              {!editing && (
                <div className="fm-step">
                  <div className="fm-step__head" id="fm-cat-label">
                    <span className="fm-step__no" aria-hidden="true">
                      1
                    </span>
                    {t('forum.compose.category')}
                  </div>
                  <div className="fm-cats" role="radiogroup" aria-labelledby="fm-cat-label">
                    {categories.map((c) => (
                      <label key={c.id} className={`fm-cat${categoryId === c.id ? ' is-checked' : ''}`}>
                        <input
                          type="radio"
                          name="fm-category"
                          value={c.id}
                          checked={categoryId === c.id}
                          onChange={() => setCategoryId(c.id)}
                        />
                        <span className="fm-cat__name">{c.name}</span>
                        {c.description && <span className="fm-cat__desc">{c.description}</span>}
                        <span className="fm-cat__count">
                          {t('forum.compose.threadCount', { count: c.threadCount })}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="fm-step">
                <label className="fm-step__head" htmlFor="fm-title">
                  <span className="fm-step__no" aria-hidden="true">
                    {step(2)}
                  </span>
                  {t('forum.compose.titleLabel')}
                  <span className="sc-counter fm-step__aside">
                    {title.length}/{FORUM_TITLE_MAX}
                  </span>
                </label>
                <input
                  id="fm-title"
                  className="sc-input fm-title-input"
                  value={title}
                  maxLength={FORUM_TITLE_MAX}
                  placeholder={t('forum.compose.titlePlaceholder')}
                  aria-invalid={title.length > 0 && !titleOk}
                  aria-describedby="fm-title-help"
                  onChange={(e) => setTitle(e.target.value)}
                />
                {title.length > 0 && !titleOk ? (
                  <div id="fm-title-help" className="sc-error">
                    {t('forum.compose.titleShort', { min: FORUM_TITLE_MIN })}
                  </div>
                ) : (
                  <p id="fm-title-help" className="fm-step__help">
                    {t('forum.compose.titleHelp')}
                  </p>
                )}
              </div>

              <div className="fm-step">
                <div className="fm-step__head fm-step__head--plain">
                  <span className="fm-step__no" aria-hidden="true">
                    {step(3)}
                  </span>
                  <MarkdownEditor
                    label={t('forum.compose.bodyLabel')}
                    value={body}
                    rows={12}
                    placeholder={t('forum.compose.bodyPlaceholder')}
                    onChange={setBody}
                  />
                </div>
              </div>

              <div className="fm-step">
                <div className="fm-step__head fm-step__head--plain">
                  <span className="fm-step__no" aria-hidden="true">
                    {step(4)}
                  </span>
                  <ScorePicker value={score} onChange={setScore} />
                </div>
              </div>

              {error && <div className="sc-error">{error}</div>}
              <div className="fm-compose-card__foot">
                <p className="fm-step__help">
                  {category && !editing
                    ? t('forum.compose.postingIn', { category: category.name })
                    : t('forum.compose.steps', { count: steps })}
                </p>
                <div className="fm-actions">
                  <button type="button" className="sc-btn" disabled={busy} onClick={() => navigate(backTo)}>
                    {t('common.cancel')}
                  </button>
                  <button type="submit" className="sc-btn sc-btn--primary" disabled={!valid || busy}>
                    <Icon name="send" size={16} />
                    {busy ? t('forum.sending') : t(editing ? 'forum.compose.save' : 'forum.compose.publish')}
                  </button>
                </div>
              </div>
            </form>

            <aside className="fm-compose-side">
              <section className="fm-side-card">
                <h2>
                  <Icon name="helpCircle" size={18} />
                  {t('forum.compose.tipsTitle')}
                </h2>
                <ul className="fm-tips">
                  {(['tip1', 'tip2', 'tip3', 'tip4'] as const).map((k) => (
                    <li key={k}>
                      <Icon name="check" size={16} />
                      {t(`forum.compose.${k}`)}
                    </li>
                  ))}
                </ul>
              </section>
              <section className="fm-side-card">
                <h2>
                  <Icon name="type" size={18} />
                  {t('forum.compose.mdTitle')}
                </h2>
                <dl className="fm-mdref">
                  <dt>**{t('forum.editor.format.bold')}**</dt>
                  <dd>
                    <strong>{t('forum.editor.format.bold')}</strong>
                  </dd>
                  <dt>*{t('forum.editor.format.italic')}*</dt>
                  <dd>
                    <em>{t('forum.editor.format.italic')}</em>
                  </dd>
                  <dt>`code`</dt>
                  <dd>
                    <code>code</code>
                  </dd>
                  <dt>- {t('forum.compose.mdItem')}</dt>
                  <dd>• {t('forum.compose.mdItem')}</dd>
                  <dt>&gt; {t('forum.editor.format.quote')}</dt>
                  <dd className="fm-mdref__quote">{t('forum.editor.format.quote')}</dd>
                  <dt>[{t('forum.compose.mdText')}](https://…)</dt>
                  <dd>
                    <span className="fm-mdref__link">{t('forum.compose.mdText')}</span>
                  </dd>
                </dl>
              </section>
            </aside>
          </div>
        )}
      </main>
    </div>
  );
}
