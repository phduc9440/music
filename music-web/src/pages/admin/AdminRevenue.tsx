import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import { Badge, Button, Card, PageHeader, Pager, StatCard, StatGrid, Table, TableState } from '../../components/ui';
import { errorMessage, formatDateTime, DEFAULT_PAGE_SIZE } from '../../components/ui/helpers';
import type { Tone } from '../../components/ui/helpers';
import { useDialog } from '../../components/ui/dialog-context';
import PaymentEventsModal from './PaymentEventsModal';
import './admin-payment-events.css';
import { billingApi } from '../../services';
import type { PaymentKind, PaymentOrder, PaymentStatus, Revenue } from '../../types';
import { formatDate, formatNumber, formatVnd, t } from '../../i18n/core';

const KINDS: PaymentKind[] = ['NEW', 'RENEW'];
const STATUSES: PaymentStatus[] = ['PENDING', 'PAID', 'FAILED', 'EXPIRED', 'REFUNDED'];
const KIND_TONE: Record<PaymentKind, Tone> = { NEW: 'primary', RENEW: 'success' };
const TONE: Record<PaymentStatus, Tone> = {
  PAID: 'success',
  PENDING: 'warning',
  FAILED: 'danger',
  EXPIRED: 'neutral',
  REFUNDED: 'violet',
  GRANTED: 'primary', // chỉ có ở lịch sử cấp gói của người dùng, không có trong danh sách đơn
};

/** Admin (mục 7.4): doanh thu theo ngày và theo gói, danh sách đơn thanh toán, hoàn tiền thủ công. */
export default function AdminRevenue() {
  const { confirm } = useDialog();
  const [revenue, setRevenue] = useState<Revenue | null>(null);
  const [orders, setOrders] = useState<PaymentOrder[] | null>(null);
  const [status, setStatus] = useState<PaymentStatus | ''>('');
  const [kind, setKind] = useState<PaymentKind | ''>('');
  // ?review=1: mở từ thông báo "cần xem lại" thì bật sẵn bộ lọc
  const [searchParams] = useSearchParams();
  const [needsReview, setNeedsReview] = useState(searchParams.get('review') === '1');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [totalPages, setTotalPages] = useState(0);
  const [totalOrders, setTotalOrders] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [logOf, setLogOf] = useState<PaymentOrder | null>(null);

  const loadRevenue = useCallback(() => {
    billingApi
      .revenue()
      .then((res) => setRevenue(res.data.result))
      .catch(() => toast.error(t('admin.revenue.loadFailed')));
  }, []);

  const loadOrders = useCallback(() => {
    billingApi
      .orders({
        status: status || undefined,
        kind: kind || undefined,
        needsReview: needsReview || undefined,
        page,
        size: pageSize,
      })
      .then((res) => {
        setOrders(res.data.result.content);
        setTotalPages(res.data.result.totalPages);
        setTotalOrders(res.data.result.totalElements);
      })
      .catch(() => toast.error(t('admin.revenue.loadFailed')));
  }, [status, kind, needsReview, page, pageSize]);

  useEffect(loadRevenue, [loadRevenue]);
  useEffect(loadOrders, [loadOrders]);

  const refund = async (order: PaymentOrder) => {
    const ok = await confirm({
      title: t('admin.revenue.refundTitle', { code: order.orderCode }),
      message: t('admin.revenue.refundMessage', { amount: formatVnd(order.amount), email: order.memberEmail ?? '' }),
      confirmLabel: t('admin.revenue.refund'),
      tone: 'danger',
    });
    if (!ok) return;
    setBusyId(order.id);
    try {
      await billingApi.refund(order.id);
      toast.success(t('admin.revenue.refunded'));
      loadOrders();
      loadRevenue();
    } catch (error) {
      toast.error(errorMessage(error, t('admin.revenue.refundFailed')));
    } finally {
      setBusyId(null);
    }
  };

  const daysWithRevenue = revenue?.byDay.filter((d) => d.count > 0).reverse() ?? [];

  return (
    <>
      <PageHeader
        title={t('admin.menu.items.revenue')}
        description={
          revenue
            ? t('admin.revenue.range', { from: formatDate(revenue.from), to: formatDate(revenue.to) })
            : t('admin.revenue.subtitle')
        }
      />

      <StatGrid>
        <StatCard
          label={t('admin.revenue.total')}
          icon="chart"
          tone="success"
          value={revenue ? formatVnd(revenue.totalAmount) : '—'}
          hint={revenue ? t('admin.revenue.orders', { count: formatNumber(revenue.orderCount) }) : undefined}
        />
        <StatCard
          label={t('admin.revenue.refundedTotal')}
          icon="refresh"
          tone="warning"
          value={revenue ? formatVnd(revenue.refundedAmount) : '—'}
          hint={revenue ? t('admin.revenue.orders', { count: formatNumber(revenue.refundedCount) }) : undefined}
        />
      </StatGrid>

      <div className="adm-grid-2">
        <Card title={t('admin.revenue.byDay')} flush>
          <Table>
            <thead>
              <tr>
                <th>{t('admin.revenue.date')}</th>
                <th>{t('admin.revenue.orderCount')}</th>
                <th>{t('admin.revenue.amount')}</th>
              </tr>
            </thead>
            <tbody>
              {!revenue && <TableState colSpan={3} loading />}
              {revenue && daysWithRevenue.length === 0 && (
                <TableState colSpan={3} icon="chart" title={t('admin.revenue.empty')} />
              )}
              {daysWithRevenue.map((d) => (
                <tr key={d.date}>
                  <td>{formatDate(d.date)}</td>
                  <td>{formatNumber(d.count)}</td>
                  <td>{formatVnd(d.amount)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>

        <Card title={t('admin.revenue.byPlan')} flush>
          <Table>
            <thead>
              <tr>
                <th>{t('admin.plan.plan')}</th>
                <th>{t('admin.revenue.orderCount')}</th>
                <th>{t('admin.revenue.amount')}</th>
              </tr>
            </thead>
            <tbody>
              {!revenue && <TableState colSpan={3} loading />}
              {revenue && revenue.byPlan.length === 0 && (
                <TableState colSpan={3} icon="chart" title={t('admin.revenue.empty')} />
              )}
              {revenue?.byPlan.map((p) => (
                <tr key={p.planCode}>
                  <td>{p.planName}</td>
                  <td>{formatNumber(p.count)}</td>
                  <td>{formatVnd(p.amount)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      </div>

      <Card
        title={t('admin.revenue.ordersTitle')}
        flush
        actions={
          <>
            <label className="pe-review-filter" title={t('admin.revenue.needsReviewHint')}>
              <input
                type="checkbox"
                checked={needsReview}
                onChange={(e) => {
                  setNeedsReview(e.target.checked);
                  setPage(0);
                }}
              />
              {t('admin.revenue.needsReview')}
            </label>
            <select
              className="adm-input"
              value={kind}
              aria-label={t('admin.revenue.kind')}
              onChange={(e) => {
                setKind(e.target.value as PaymentKind | '');
                setPage(0);
              }}
            >
              <option value="">{t('admin.revenue.allKinds')}</option>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`billing.kind.${k}`)}
                </option>
              ))}
            </select>
            <select
              className="adm-input"
              value={status}
              aria-label={t('admin.revenue.status')}
              onChange={(e) => {
                setStatus(e.target.value as PaymentStatus | '');
                setPage(0);
              }}
            >
              <option value="">{t('admin.revenue.allStatuses')}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`billing.result.status.${s}`)}
                </option>
              ))}
            </select>
          </>
        }
      >
        <Table>
          <thead>
            <tr>
              <th>{t('admin.revenue.code')}</th>
              <th>{t('admin.revenue.buyer')}</th>
              <th>{t('admin.plan.plan')}</th>
              <th>{t('admin.revenue.kind')}</th>
              <th>{t('admin.revenue.amount')}</th>
              <th>{t('admin.revenue.status')}</th>
              <th>{t('admin.revenue.created')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {!orders && <TableState colSpan={8} loading />}
            {orders && orders.length === 0 && (
              <TableState colSpan={8} icon="inbox" title={t('admin.revenue.noOrders')} />
            )}
            {orders?.map((o) => (
              <tr key={o.id}>
                <td className="adm-code">{o.orderCode}</td>
                <td>{o.memberEmail}</td>
                <td>
                  {o.planName} · {t(`billing.period.${o.period}`)}
                </td>
                <td>
                  <Badge tone={KIND_TONE[o.kind]}>{t(`billing.kind.${o.kind}`)}</Badge>
                </td>
                <td>{formatVnd(o.amount)}</td>
                <td>
                  <span className="pe-status">
                    <Badge tone={TONE[o.status]}>{t(`billing.result.status.${o.status}`)}</Badge>
                    {o.needsReview && (
                      <span title={t('admin.revenue.needsReviewHint')}>
                        <Badge tone="danger">{t('admin.revenue.needsReview')}</Badge>
                      </span>
                    )}
                  </span>
                </td>
                <td className="adm-nowrap adm-muted">{formatDateTime(o.createdAt)}</td>
                <td className="adm-nowrap">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`${t('admin.revenue.events')} ${o.orderCode}`}
                    onClick={() => setLogOf(o)}
                  >
                    {t('admin.revenue.events')}
                  </Button>
                  {o.status === 'PAID' && (
                    <Button size="sm" variant="ghost" disabled={busyId === o.id} onClick={() => refund(o)}>
                      {t('admin.revenue.refund')}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
        <Pager
          page={page}
          totalPages={totalPages}
          totalElements={totalOrders}
          unit={t('admin.revenue.orderUnit')}
          onChange={setPage}
          pageSize={pageSize}
          onPageSizeChange={(n) => {
            setPageSize(n);
            setPage(0);
          }}
        />
      </Card>
      {logOf && <PaymentEventsModal order={logOf} onClose={() => setLogOf(null)} />}
    </>
  );
}
