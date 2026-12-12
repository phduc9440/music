import { useEffect, useState } from 'react';
import Modal from '../../components/scores/common/Modal';
import { Badge, Table, TableState } from '../../components/ui';
import { formatDateTime } from '../../components/ui/helpers';
import type { Tone } from '../../components/ui/helpers';
import { billingApi } from '../../services';
import type { PaymentEvent, PaymentOrder } from '../../types';
import { hasKey, t } from '../../i18n/core';
import './admin-payment-events.css';

/** Màu kết quả: đã trả / xác nhận là xanh, bỏ qua hợp lệ là xám, bị từ chối hay lỗi là đỏ. */
const RESULT_TONE: Record<string, Tone> = {
  OK: 'success',
  PAID: 'success',
  ALREADY_CONFIRMED: 'neutral',
  ALREADY_HANDLED: 'neutral',
  NO_ANSWER: 'warning',
  RESUMED: 'neutral',
  EXPIRED: 'warning',
  FAILED: 'warning',
  INVALID_SIGNATURE: 'danger',
  INVALID_AMOUNT: 'danger',
  ORDER_NOT_FOUND: 'danger',
  ERROR: 'danger',
};

/** Dữ liệu thô dễ đọc: JSON thì thụt lề, không phải JSON thì để nguyên. */
const pretty = (raw: string) => {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
};

/** Nhật ký thanh toán của một đơn (P-05): mọi lần IPN, trang kết quả, đối soát chạm tới đơn, cũ trước. */
export default function PaymentEventsModal({ order, onClose }: { order: PaymentOrder; onClose: () => void }) {
  const [events, setEvents] = useState<PaymentEvent[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    billingApi
      .orderEvents(order.id)
      .then((res) => setEvents(res.data.result))
      .catch(() => setFailed(true));
  }, [order.id]);

  return (
    <Modal title={t('admin.revenue.eventsTitle', { code: order.orderCode })} onClose={onClose} className="pe-modal">
      <p className="pe-hint">{t('admin.revenue.eventsHint')}</p>
      <Table minWidth={640}>
        <thead>
          <tr>
            <th>{t('admin.revenue.eventTime')}</th>
            <th>{t('admin.revenue.eventSource')}</th>
            <th>{t('admin.revenue.eventResult')}</th>
            <th>{t('admin.revenue.eventIp')}</th>
            <th>{t('admin.revenue.eventPayload')}</th>
          </tr>
        </thead>
        <tbody>
          {failed && <TableState colSpan={5} icon="inbox" title={t('admin.revenue.eventsLoadFailed')} />}
          {!failed && !events && <TableState colSpan={5} loading />}
          {events && events.length === 0 && (
            <TableState colSpan={5} icon="inbox" title={t('admin.revenue.eventsEmpty')} />
          )}
          {events?.map((e) => (
            <tr key={e.id}>
              <td className="adm-nowrap adm-muted">{formatDateTime(e.createdAt)}</td>
              <td className="adm-nowrap">{t(`admin.revenue.eventSources.${e.source}`)}</td>
              <td>
                <Badge tone={RESULT_TONE[e.result] ?? 'neutral'}>
                  {hasKey(`admin.revenue.eventResults.${e.result}`)
                    ? t(`admin.revenue.eventResults.${e.result}`)
                    : e.result}
                </Badge>
              </td>
              <td className="adm-code">{e.clientIp ?? '—'}</td>
              <td>
                {e.payload ? (
                  <details className="pe-payload">
                    <summary>{t('admin.revenue.eventShowPayload')}</summary>
                    <pre>{pretty(e.payload)}</pre>
                  </details>
                ) : (
                  '—'
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Modal>
  );
}
