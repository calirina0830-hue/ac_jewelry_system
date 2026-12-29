import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import {
  bulkTransitionReservations,
  deleteAllArchivedReservations,
} from "@/actions/reservations";
import {
  BulkReviewButton,
  BulkRowCheckbox,
  BulkSelectAll,
  BulkSelectionCount,
  BulkSelectionMessage,
  BulkSelectionProvider,
  BulkSubmitButton,
} from "@/components/reservations/bulk-reservation-controls";
import {
  GroupActions,
  ReservationOrderActions,
} from "@/components/reservations/reservation-group-actions";
import { ReservationEditModal } from "@/components/reservations/reservation-edit-modal";
import { ReservationStatus } from "@/components/reservations/reservation-status";
import { ReservationFilters } from "@/components/reservations/reservation-filters";
import {
  ReservationItemCell,
  type ReservationItemSummary,
} from "@/components/reservations/reservation-item-cell";
import { CustomerInvoicePreview } from "@/components/reservations/customer-invoice-preview";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { PageNotice } from "@/components/ui/page-notice";
import { Pagination } from "@/components/ui/pagination";
import { SortLink } from "@/components/ui/sort-link";
import { getCurrentProfile, roleCanWrite, roleIsAdmin } from "@/lib/auth";
import { formatCurrency, formatManilaDateTime } from "@/lib/format";
import { loadCustomerInvoice } from "@/lib/reservations/customer-invoice";
import { toSearchParams, toSearchPattern } from "@/lib/query";
import { filterEndExclusiveIso, filterStartIso } from "@/lib/reservations/date-filter";
import {
  PRIVATE_SEARCH_COOKIE_NAMES,
  readPrivateSearchTerm,
} from "@/lib/private-search";
import { getPaymentIneligibilityReason } from "@/lib/reservations/payment-eligibility";
import { createClient } from "@/lib/supabase/server";
import { loadReservationEditData } from "@/lib/reservations/reservation-edit-data";
import {
  reservationIdSchema,
  reservationQuerySchema,
} from "@/lib/validation/reservations";

export const metadata: Metadata = { title: "Reservations" };

const BULK_RESERVATION_FORM_ID = "bulk-reservation-form";

const STATUS_TABS = [
  { value: "reserved", label: "Reserved" },
  { value: "paid", label: "Paid" },
  { value: "delivered", label: "Delivered" },
  { value: "cancelled", label: "Cancelled" },
] as const;

const PAYMENT_FILTERS = [
  { value: "all", label: "All" },
  { value: "reserved", label: "Reserved" },
  { value: "partially-paid", label: "Partially paid" },
] as const;

function getEmptyStateConfig(status: string, archive: string, canWrite: boolean, search: string) {
  if (search) {
    return {
      title: "No matching reservations",
      description: "Try adjusting the search or filters.",
      actionHref: undefined,
      actionLabel: undefined,
    };
  }

  if (archive === "archived" || (status === "all" && archive === "archived")) {
    return {
      title: "No archived orders",
      description: "There are no archived orders matching the current filters.",
      actionHref: undefined,
      actionLabel: undefined,
    };
  }

  switch (status) {
    case "reserved":
      return {
        title: "No reserved orders",
        description: "There are no reserved orders matching the current filters.",
        actionHref: canWrite ? "/reservations/new" : undefined,
        actionLabel: canWrite ? "Create first reservation" : undefined,
      };
    case "paid":
      return {
        title: "No paid orders",
        description: "There are no paid orders matching the current filters.",
        actionHref: undefined,
        actionLabel: undefined,
      };
    case "partially-paid":
      return {
        title: "No partially paid orders",
        description:
          "There are no orders with an active payment and a remaining balance.",
        actionHref: undefined,
        actionLabel: undefined,
      };
    case "delivered":
      return {
        title: "No delivered orders",
        description: "There are no delivered orders matching the current filters.",
        actionHref: undefined,
        actionLabel: undefined,
      };
    case "cancelled":
      return {
        title: "No cancelled orders",
        description: "There are no cancelled orders matching the current filters.",
        actionHref: undefined,
        actionLabel: undefined,
      };
    case "all":
      return {
        title: "No active orders",
        description: "There are no active orders matching the current filters.",
        actionHref: canWrite ? "/reservations/new" : undefined,
        actionLabel: canWrite ? "Create first reservation" : undefined,
      };
    default:
      return {
        title: "No reservations yet",
        description: "Create the first reservation to begin tracking customer jewelry orders.",
        actionHref: canWrite ? "/reservations/new" : undefined,
        actionLabel: canWrite ? "Create first reservation" : undefined,
      };
  }
}

type ReservationsPageProps = {
  searchParams: Promise<{
    q?: string;
    liveBatch?: string;
    fromDate?: string;
    toDate?: string;
    status?: string;
    archive?: string;
    sort?: string;
    direction?: string;
    page?: string;
    pageSize?: string;
    invoiceCustomer?: string;
    editOrder?: string;
    message?: string;
    error?: string;
  }>;
};

export default async function ReservationsPage({
  searchParams,
}: ReservationsPageProps) {
  const rawParams = await searchParams;
  const invoiceCustomer = rawParams.invoiceCustomer?.trim() ?? "";
  // Start authentication immediately, but do not put it on the critical path
  // for an ordinary list request. The profile is only required up front when
  // a private search cookie must be checked against its owner.
  const profilePromise = getCurrentProfile();
  const [supabase, cookieStore] = await Promise.all([
    createClient(),
    cookies(),
  ]);
  const privateSearchCookie = cookieStore.get(
    PRIVATE_SEARCH_COOKIE_NAMES.reservations,
  )?.value;
  const profileForPrivateSearch = privateSearchCookie
    ? await profilePromise
    : null;
  const search = readPrivateSearchTerm(
    privateSearchCookie,
    profileForPrivateSearch?.id,
  );
  const parsedEditOrder = reservationIdSchema.safeParse(rawParams.editOrder);
  const editFormPromise = parsedEditOrder.success
    ? loadReservationEditData(supabase, parsedEditOrder.data)
    : Promise.resolve(null);
  const customerInvoicePromise = invoiceCustomer
    ? loadCustomerInvoice(supabase, invoiceCustomer)
    : Promise.resolve(null);
  const filters = reservationQuerySchema.parse({ ...rawParams, q: search });
  if (rawParams.q !== undefined) {
    redirect(
      "/reservations?" +
        toSearchParams({
          liveBatch: filters.liveBatch,
          fromDate: filters.fromDate,
          toDate: filters.toDate,
          status: filters.status,
          archive: filters.archive,
          payment: filters.payment !== "all" ? filters.payment : undefined,
          sort: rawParams.sort ? filters.sort : undefined,
          direction: rawParams.sort ? filters.direction : undefined,
          page: filters.page,
          pageSize: filters.pageSize !== "10" ? filters.pageSize : undefined,
          invoiceCustomer: invoiceCustomer || undefined,
        }).toString(),
    );
  }
  const isAll = filters.pageSize === "all";
  const limit = isAll ? null : Number(filters.pageSize);
  const isDeliveredView = filters.status === "delivered";

  // Start independent classification and item-search reads together so the
  // main reservation query does not wait for them one after another.
  const classificationPromise =
    filters.status === "partially-paid"
      ?supabase.rpc("get_partially_paid_reservation_ids")
      : Promise.resolve({ data: null, error: null });
  const itemMatchPromise = search
    ? supabase
        .from("reservation_items")
        .select("reservation_id")
        .or(
          "sku.ilike." +
            toSearchPattern(search) +
            ",item_name.ilike." +
            toSearchPattern(search),
        )
    : Promise.resolve({ data: [] as Array<{ reservation_id: string }> });
  const [classificationResult, itemMatchResult] = await Promise.all([
    classificationPromise,
    itemMatchPromise,
  ]);
  const classificationIds = classificationResult.data;
  const classificationError = classificationResult.error;
  const classificationIdList = classificationIds ?? [];
  const itemMatchIds = [
    ...new Set((itemMatchResult.data ?? []).map((item) => item.reservation_id)),
  ];

  // No exact count: counting the aggregated view doubles the database work on
  // every load, and the cap notice below only needs to know the cap was hit.
  let query = supabase.from("reservation_list").select("*");

  if (isDeliveredView) {
    // Any release sets delivered_at. This tab lists only the released part of
    // an order; its remaining items and downpayment stay in Reserved.
    query = query.not("delivered_at", "is", null);
  } else if (filters.status === "reserved") {
    // Paid orders are read too: a partly released order stays here whatever
    // its payment status. Only a released order can be partly released, and
    // any release sets delivered_at, so other Paid orders are skipped. The
    // row filter below applies the exact rule.
    query = query.or(
      "status.eq.reserved,and(status.eq.paid,delivered_at.not.is.null)",
    );
  } else if (filters.status === "partially-paid") {
    // Partial payment is a derived state: the reservation must still be
    // Reserved, have an active payment, and retain a balance.
    query = query
      .eq("status", "reserved")
      .gt("balance", 0)
      .in(
        "id",
        classificationError || classificationIdList.length === 0
          ? ["00000000-0000-0000-0000-000000000000"]
          : classificationIdList,
      );
  } else if (filters.status === "paid") {
    // Delivery is tracked independently from the financial status. A delivered
    // reservation can therefore still have status = "paid"; keep it out of
    // the Paid tab once its delivery timestamp has been recorded.
    query = query.eq("status", "paid").is("delivered_at", null);
  } else if (filters.status === "cancelled") {
    query = query.eq("status", filters.status);
  }

  // The Reserved tab's payment filter (Reserved / Partially paid) is applied
  // to the customer rows below, using the same rule as the Status column.

  if (filters.archive === "active") {
    query = query.is("archived_at", null);
  } else if (filters.archive === "archived") {
    query = query.not("archived_at", "is", null);
  }

  if (filters.liveBatch) {
    query = query.eq("live_batch", filters.liveBatch);
  }

  const operationalDateColumn =
    filters.status === "paid"
      ? "paid_at"
      : isDeliveredView
        ? "delivered_at"
        : filters.status === "cancelled"
          ? "cancelled_at"
          : "reserved_at";
  const sortColumn = rawParams.sort ? filters.sort : operationalDateColumn;
  if (filters.fromDate) {
    query = query.gte(operationalDateColumn, filterStartIso(filters.fromDate));
  }
  if (filters.toDate) {
    query = query.lt(operationalDateColumn, filterEndExclusiveIso(filters.toDate));
  }

  if (search) {
    const pattern = toSearchPattern(search);
    let condition =
      "customer_name.ilike." +
      pattern +
      ",customer_facebook_name.ilike." +
      pattern;
    if (itemMatchIds.length) {
      condition += ",id.in.(" + itemMatchIds.join(",") + ")";
    }
    query = query.or(condition);
  }

  const orderedQuery = query.order(sortColumn, { ascending: filters.direction === "asc" });
  // Fetch the matching records before grouping. Pagination happens after
  // customer grouping so one customer's orders cannot be split across pages.
  // Keep the same 2,000-record safety ceiling used by the See All view.
  const reservationsPromise = orderedQuery.limit(2000);
  const [
    { data: reservations, error },
    profile,
    customerInvoice,
    editForm,
  ] = await Promise.all([
    reservationsPromise,
    profilePromise,
    customerInvoicePromise,
    editFormPromise,
  ]);
  const canWrite = roleCanWrite(profile?.role);
  const isAdmin = roleIsAdmin(profile?.role);

  const reservationIds = (reservations ?? []).map(
    (reservation) => reservation.id,
  );
  const resMap = new Map((reservations ?? []).map((r) => [r.id, r]));
  const itemsByReservation = new Map<string, ReservationItemSummary[]>();
  const releasedValueByReservation = new Map<string, number>();
  const remainingValueByReservation = new Map<string, number>();
  const downpaymentAppliedByReservation = new Map<string, number>();
  // Reservations with at least one confirmed release (shipment with status shipped).
  const shippedReservationIds = new Set<string>();
  const activePaidByReservation = new Map<string, number>();
  if (reservationIds.length) {
    // These reads are independent, so avoid waiting for one network round trip
    // before starting the other.
    const [
      { data: reservationItems },
      { data: shipments },
      { data: paymentRows },
    ] = await Promise.all([
      supabase
        .from("reservation_items")
        .select("id, reservation_id, sku, item_name, category, quantity, unit_price, discount, price_confirmed, ordered_at")
        .in("reservation_id", reservationIds)
        .order("created_at"),
      supabase
        .from("reservation_shipments")
        .select(
          "id, reservation_id, status, downpayment_applied, reservation_shipment_items(reservation_item_id, quantity)",
        )
        .in("reservation_id", reservationIds)
        .eq("status", "shipped"),
      supabase
        .from("reservation_payments")
        .select("reservation_id, amount")
        .in("reservation_id", reservationIds)
        .is("voided_at", null),
    ]);

    for (const payment of paymentRows ?? []) {
      activePaidByReservation.set(
        payment.reservation_id,
        (activePaidByReservation.get(payment.reservation_id) ?? 0) +
          Number(payment.amount),
      );
    }

    const shippedResIds = new Set((shipments ?? []).map((s) => s.reservation_id));
    for (const s of shipments ?? []) {
      shippedReservationIds.add(s.reservation_id);
      downpaymentAppliedByReservation.set(
        s.reservation_id,
        (downpaymentAppliedByReservation.get(s.reservation_id) ?? 0) + Number(s.downpayment_applied ?? 0),
      );
    }

    const shippedByItem = new Map<string, number>();
    for (const shipment of shipments ?? []) {
      for (const shipmentItem of shipment.reservation_shipment_items ?? []) {
        shippedByItem.set(
          shipmentItem.reservation_item_id,
          (shippedByItem.get(shipmentItem.reservation_item_id) ?? 0) +
            Number(shipmentItem.quantity),
        );
      }
    }

    for (const item of reservationItems ?? []) {
      const totalQty = Number(item.quantity);
      const shippedQty = Math.min(shippedByItem.get(item.id) ?? 0, totalQty);
      const remainingQty = Math.max(totalQty - shippedQty, 0);

      const unitPrice = Number(item.unit_price ?? 0);
      const discount = Number(item.discount ?? 0);
      const fractionOfLine = totalQty > 0 ? 1 / totalQty : 0;

      const releasedItemValue =
        shippedQty > 0
          ? Math.max(unitPrice * shippedQty - discount * (shippedQty * fractionOfLine), 0)
          : 0;
      const remainingItemValue =
        remainingQty > 0
          ? Math.max(unitPrice * remainingQty - discount * (remainingQty * fractionOfLine), 0)
          : 0;

      releasedValueByReservation.set(
        item.reservation_id,
        (releasedValueByReservation.get(item.reservation_id) ?? 0) + releasedItemValue,
      );
      remainingValueByReservation.set(
        item.reservation_id,
        (remainingValueByReservation.get(item.reservation_id) ?? 0) + remainingItemValue,
      );

      // Released quantities belong in Delivered, never in Reserved or Paid.
      // Keep a partially released line visible while it still has an unreleased
      // quantity, but remove it once the full line has shipped.
      if (
        (filters.status === "reserved" ||
          filters.status === "partially-paid" ||
          filters.status === "paid") &&
        remainingQty <= 0
      ) {
        continue;
      }
      // On the Delivered tab, show released items for an explicitly delivered
      // reservation. For a delivered reservation without shipment records,
      // retain the reservation items as the delivered record.
      if (isDeliveredView) {
        if (shippedResIds.has(item.reservation_id)) {
          if (shippedQty <= 0) continue;
        } else if (resMap.get(item.reservation_id)?.delivered_at == null) {
          continue;
        }
      }

      // Show the quantity and amount that belong to the current tab: the
      // unreleased part in Reserved/Paid, the released part in Delivered,
      // and the whole line everywhere else.
      const showsRemaining =
        filters.status === "reserved" ||
        filters.status === "partially-paid" ||
        filters.status === "paid";
      const showsReleased =
        isDeliveredView && shippedResIds.has(item.reservation_id);
      const fullLineValue = Math.max(unitPrice * totalQty - discount, 0);
      const summary: ReservationItemSummary = {
        sku: item.sku ?? "",
        itemName: item.item_name ?? "",
        category: item.category ?? "",
        orderedAt: item.ordered_at ?? null,
        quantity: showsRemaining
          ? remainingQty
          : showsReleased
            ? shippedQty
            : totalQty,
        amount: showsRemaining
          ? remainingItemValue
          : showsReleased
            ? releasedItemValue
            : fullLineValue,
        pricePending: !item.price_confirmed,
      };
      const existing = itemsByReservation.get(item.reservation_id);
      if (existing) {
        existing.push(summary);
      } else {
        itemsByReservation.set(item.reservation_id, [summary]);
      }
    }
  }

  const bulkEnabled =
    (filters.archive === "active" &&
      (isAdmin ||
        (canWrite &&
          (filters.status === "reserved" ||
            filters.status === "partially-paid" ||
            filters.status === "paid")))) ||
    (filters.archive === "archived" && isAdmin);
  const queryValues = {
    liveBatch: filters.liveBatch || undefined,
    fromDate: filters.fromDate || undefined,
    toDate: filters.toDate || undefined,
    status: filters.status,
    archive: filters.archive,
    payment: filters.payment !== "all" ? filters.payment : undefined,
    pageSize: filters.pageSize !== "10" ? filters.pageSize : undefined,
    sort: sortColumn,
    direction: filters.direction,
  };
  // A release records a delivery date, but the order stays in Reserved until
  // every item is out. Items were already narrowed to unreleased ones here.
  // An order keeps showing in Reserved while it has unreleased items after a
  // confirmed release, even though its delivery date is set. Manual "Mark as
  // Delivered" has no shipment, so it still leaves Reserved.
  const isPartlyReleased = (reservationId: string) =>
    shippedReservationIds.has(reservationId) &&
    (itemsByReservation.get(reservationId)?.length ?? 0) > 0;
  const visibleReservations = (reservations ?? []).filter((reservation) =>
    filters.status === "reserved"
      ? (reservation.status === "reserved" && reservation.delivered_at == null) ||
        isPartlyReleased(reservation.id)
      : (filters.status !== "paid" && filters.status !== "partially-paid") ||
        (itemsByReservation.get(reservation.id)?.length ?? 0) > 0,
  );

  type ReservationRow = NonNullable<typeof reservations>[number];
  type CustomerGroup = {
    key: string;
    customerName: string;
    facebookName: string | null;
    phone: string | null;
    items: ReservationRow[];
    totalAmount: number;
    totalPaid: number;
    totalDownpayment: number;
    totalBalance: number;
  };

  const customerGroups: CustomerGroup[] = [];
  const groupIndexByKey = new Map<string, number>();

  function normalizeCustomerPart(value: string | null | undefined) {
    return (value ?? "")
      .normalize("NFKC")
      .trim()
      .replace(/\s+/g, " ")
      .toLocaleLowerCase();
  }

  for (const reservation of visibleReservations) {
    let resTotal = Number(reservation.total);
    let resPaid = activePaidByReservation.get(reservation.id) ?? 0;
    let resDownpayment = 0;
    let resBalance = Number(reservation.balance);

    if (isDeliveredView) {
      // In delivered view: if this reservation had partial releases, show the released goods value,
      // the downpayment applied to those released shipments, and the remaining balance on them.
      const hasShipments = downpaymentAppliedByReservation.has(reservation.id) || (releasedValueByReservation.get(reservation.id) ?? 0) > 0;
      resDownpayment = downpaymentAppliedByReservation.get(reservation.id) ?? 0;
      if (hasShipments) {
        resTotal = releasedValueByReservation.get(reservation.id) ?? 0;
        resPaid = resDownpayment;
        resBalance = Math.max(resTotal - resPaid, 0);
      } else if (reservation.delivered_at == null) {
        // A reservation without released items still belongs in Delivered only
        // when the user explicitly marked that reservation as delivered.
        continue;
      }
    } else if (
      filters.status === "reserved" ||
      filters.status === "partially-paid"
    ) {
      // In reserved view: if items were partially released, show the remaining items value,
      // unapplied downpayment, and balance due on remaining items.
      const hasShipments = downpaymentAppliedByReservation.has(reservation.id) || (releasedValueByReservation.get(reservation.id) ?? 0) > 0;
      if (hasShipments) {
        resTotal = remainingValueByReservation.get(reservation.id) ?? resTotal;
        const appliedDp = downpaymentAppliedByReservation.get(reservation.id) ?? 0;
        resPaid = Math.max(resPaid - appliedDp, 0);
        resBalance = Math.max(resTotal - resPaid, 0);
      }
    }

    // Every reservation view is grouped by normalized customer name. Order
    // dates belong to the individual items and never create a new customer
    // row, even when the customer has a newer order.
    const normalizedName = normalizeCustomerPart(reservation.customer_name);
    const normalizedKey = normalizedName
      ? "customer-name:" + normalizedName
      : "reservation:" + reservation.id;

    const existingIndex = groupIndexByKey.get(normalizedKey);
    if (existingIndex !== undefined) {
      const group = customerGroups[existingIndex];
      group.items.push(reservation);
      group.totalAmount += resTotal;
      group.totalPaid += resPaid;
      group.totalDownpayment += resDownpayment;
      group.totalBalance += resBalance;
      if (!group.facebookName && reservation.customer_facebook_name) {
        group.facebookName = reservation.customer_facebook_name;
      }
      if (!group.phone && reservation.customer_phone) {
        group.phone = reservation.customer_phone;
      }
    } else {
      groupIndexByKey.set(normalizedKey, customerGroups.length);
      customerGroups.push({
        key: normalizedKey,
        customerName: reservation.customer_name ?? "Unnamed Customer",
        facebookName: reservation.customer_facebook_name ?? null,
        phone: reservation.customer_phone ?? null,
        items: [reservation],
        totalAmount: resTotal,
        totalPaid: resPaid,
        totalDownpayment: resDownpayment,
        totalBalance: resBalance,
      });
    }
  }

  // Groups keep the query order (newest reserved_at first by default, so a
  // fresh import lands on top). Only an explicit Customer sort reorders them
  // alphabetically.
  // A customer row reads "Partially paid" when something is paid and a
  // balance remains; otherwise it reads "Reserved". The payment filter keeps
  // only the rows whose Status matches.
  const isGroupPartiallyPaid = (group: CustomerGroup) =>
    filters.status === "partially-paid" ||
    (filters.status === "reserved" && group.totalPaid > 0 && group.totalBalance > 0);
  if (filters.status === "reserved" && filters.payment !== "all") {
    const wantPartiallyPaid = filters.payment === "partially-paid";
    const kept = customerGroups.filter(
      (group) => isGroupPartiallyPaid(group) === wantPartiallyPaid,
    );
    customerGroups.splice(0, customerGroups.length, ...kept);
  }

  // Every item from all of a customer's reservations, listed in one row.
  // Clicking the Reserved header sorts those items by their own date (the
  // live/order date, falling back to the reservation date) and orders the
  // customers by their latest item — the same date the Reserved column shows.
  const itemDateSort =
    rawParams.sort === "reserved_at" && operationalDateColumn === "reserved_at";
  const itemDirectionFactor = filters.direction === "asc" ? 1 : -1;
  const combinedItemsByGroup = new Map<string, ReservationItemSummary[]>();
  const groupSortTime = new Map<string, number>();
  // Latest item order date/time per customer, shown in the Reserved column.
  const latestItemDateByGroup = new Map<string, string>();
  for (const group of customerGroups) {
    const dated = group.items.flatMap((reservation) =>
      (itemsByReservation.get(reservation.id) ?? []).map((item) => {
        const date = item.orderedAt ?? reservation.reserved_at ?? "";
        return { item, date, time: Date.parse(date) || 0 };
      }),
    );
    let latest: (typeof dated)[number] | undefined;
    for (const entry of dated) {
      if (!latest || entry.time > latest.time) latest = entry;
    }
    if (latest?.date) latestItemDateByGroup.set(group.key, latest.date);
    if (itemDateSort) {
      dated.sort((a, b) => itemDirectionFactor * (a.time - b.time));
    }
    combinedItemsByGroup.set(group.key, dated.map((entry) => entry.item));
    groupSortTime.set(group.key, latest?.time ?? 0);
  }
  if (itemDateSort) {
    customerGroups.sort(
      (a, b) =>
        itemDirectionFactor *
        ((groupSortTime.get(a.key) ?? 0) - (groupSortTime.get(b.key) ?? 0)),
    );
  }

  if (sortColumn === "customer_name") {
    const directionFactor = filters.direction === "asc" ? 1 : -1;
    customerGroups.sort(
      (a, b) =>
        directionFactor *
        normalizeCustomerPart(a.customerName).localeCompare(
          normalizeCustomerPart(b.customerName),
          undefined,
          { sensitivity: "base" },
        ),
    );
  }

  const pageCount = isAll || !limit
    ? 1
    : Math.max(1, Math.ceil(customerGroups.length / limit));
  const pageSize = limit ?? 0;
  const pageStart = isAll ? 0 : (filters.page - 1) * pageSize;
  const visibleCustomerGroups = isAll
    ? customerGroups
    : customerGroups.slice(pageStart, pageStart + pageSize);
  const visiblePageReservationIds = new Set(
    visibleCustomerGroups.flatMap((group) =>
      group.items.map((reservation) => reservation.id),
    ),
  );
  const pageReservations = visibleReservations.filter((reservation) =>
    visiblePageReservationIds.has(reservation.id),
  );
  const bulkSelectionRows = bulkEnabled
    ? pageReservations.map((reservation) => ({
        id: reservation.id,
        label: reservation.customer_name ?? "Unnamed customer",
        paymentIneligibilityReason:
          getPaymentIneligibilityReason(reservation),
      }))
    : [];
  const reservationRecordCount = pageReservations.length;
  const tableRowCount = visibleCustomerGroups.length;
  // Summary covers every customer matching the current tab and filters, not
  // just the visible page.
  const summary = customerGroups.reduce(
    (totals, group) => ({
      reservations: totals.reservations + group.items.length,
      amount: totals.amount + group.totalAmount,
      paid: totals.paid + group.totalPaid,
      balance: totals.balance + group.totalBalance,
    }),
    { reservations: 0, amount: 0, paid: 0, balance: 0 },
  );
  const summaryCapped = (reservations?.length ?? 0) >= 2000;
  // The customer whose invoice panel is open, for its "Other actions".
  const invoiceGroup = customerInvoice
    ? customerGroups.find(
        (group) =>
          normalizeCustomerPart(group.customerName) ===
          normalizeCustomerPart(customerInvoice.customerName),
      )
    : undefined;
  const editListQuery = {
    ...queryValues,
    page: filters.page > 1 ? filters.page : undefined,
  };
  const editHrefFor = (reservationId: string) =>
    "/reservations?" +
    toSearchParams({ ...editListQuery, editOrder: reservationId }).toString();
  const editOpen = canWrite && editForm?.status === "ok" ? editForm : null;
  const editCloseHref =
    "/reservations?" +
    toSearchParams({
      ...editListQuery,
      invoiceCustomer: invoiceCustomer || undefined,
    }).toString();
  const editCustomerReservations = editOpen
    ? (
        customerGroups.find((group) =>
          group.items.some((item) => item.id === editOpen.initialValue.id),
        )?.items ?? []
      ).filter((item) => item.status === "reserved" && !item.archived_at)
    : [];
  const editCustomerOrders =
    editOpen && editCustomerReservations.length > 0
      ? {
          ids: editCustomerReservations.map((item) => item.id),
          paid: (
            editCustomerReservations.reduce(
              (total, item) =>
                total +
                Math.round((activePaidByReservation.get(item.id) ?? 0) * 100),
              0,
            ) / 100
          ).toFixed(2),
          otherOrdersTotalCents: editCustomerReservations
            .filter((item) => item.id !== editOpen.initialValue.id)
            .reduce((total, item) => total + Math.round(Number(item.total) * 100), 0),
        }
      : undefined;
  const editOrderTabs = editOpen
    ? editCustomerReservations
        .map((item, index) => ({
          id: item.id,
          href: editCloseHref + "&editOrder=" + item.id,
          label: "Order " + (index + 1),
        }))
    : [];
  const invoiceHrefFor = (customerName: string) =>
    "/reservations?" +
    toSearchParams({ ...queryValues, invoiceCustomer: customerName }).toString();

  return (
    <div className="mx-auto max-w-[1550px] px-5 py-8 sm:px-8 lg:px-10 lg:py-10">
      <PageHeader
        actionHref={canWrite ? "/reservations/new" : undefined}
        actionLabel={canWrite ? "Create reservation" : undefined}
        description="Manage active jewelry reservations, customer commitments, and balances."
        eyebrow="Order management"
        title="Reservations"
      >
        {canWrite && (
          <>
            <Link
              className="inline-flex h-11 items-center rounded-xl border border-border bg-white px-5 text-sm font-semibold text-ink hover:border-gold"
              href="/reservations/import"
            >
              Import Live Orders
            </Link>
            {/* Plain <a>, not <Link>: Link prefetches in production, which ran the
                export (and logged "csv_exported") on every page view. */}
            <a
              className="inline-flex h-11 items-center rounded-xl border border-border bg-white px-5 text-sm font-semibold text-ink hover:border-gold"
              href={
                "/reservations/export?" +
                toSearchParams(queryValues).toString()
              }
            >
              Export CSV
            </a>
          </>
        )}
      </PageHeader>
      <PageNotice error={rawParams.error} message={rawParams.message} />

      {editOpen && (
        <ReservationEditModal
          closeHref={editCloseHref}
          customerOrders={editCustomerOrders}
          customers={editOpen.options.customers}
          initialValue={editOpen.initialValue}
          key={editOpen.initialValue.id}
          optionsFailed={editOpen.options.hasError}
          orderTabs={editOrderTabs}
        />
      )}

      {customerInvoice && !editOpen && (
        <CustomerInvoicePreview
          editBaseHref={editCloseHref}
          closeHref={
            "/reservations?" +
            toSearchParams({
              ...queryValues,
              invoiceCustomer: undefined,
            }).toString()
          }
          downloadHref={
            "/reservations/invoice/pdf?customer=" +
            encodeURIComponent(customerInvoice.customerName)
          }
          invoice={customerInvoice}
          canWrite={canWrite}
          role={profile?.role}
          orderActions={
            invoiceGroup ? (
              <ReservationOrderActions
                isAdmin={isAdmin}
                reservations={invoiceGroup.items}
              />
            ) : undefined
          }
          printHref={
            "/reservations/invoice/pdf?customer=" +
            encodeURIComponent(customerInvoice.customerName) +
            "&view=print"
          }
        />
      )}

      <nav
        aria-label="Reservation status views"
        className="mt-6 flex flex-wrap gap-2"
      >
        {STATUS_TABS.map((tab) => {
          const params = toSearchParams({
            liveBatch: filters.liveBatch || undefined,
            fromDate: filters.fromDate || undefined,
            toDate: filters.toDate || undefined,
            status: tab.value,
            archive: "active",
            pageSize: filters.pageSize !== "10" ? filters.pageSize : undefined,
            sort: tab.value === filters.status ? sortColumn : undefined,
            direction: filters.direction,
          });
          const active = filters.archive === "active" && filters.status === tab.value;

          return (
            <Link
              aria-current={active ? "page" : undefined}
              className={
                "rounded-xl border px-4 py-2.5 text-sm font-bold transition " +
                (active
                  ? "border-ink bg-ink text-white"
                  : "border-border bg-white text-muted hover:border-gold hover:text-ink")
              }
              href={"/reservations?" + params.toString()}
              key={tab.value}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>

      {filters.status === "reserved" && (
        <nav
          aria-label="Payment filter"
          className="mt-3 flex flex-wrap items-center gap-2"
        >
          <span className="mr-1 text-[11px] font-bold uppercase tracking-[0.1em] text-muted">
            Payment
          </span>
          {PAYMENT_FILTERS.map((option) => {
            const params = toSearchParams({
              liveBatch: filters.liveBatch || undefined,
              fromDate: filters.fromDate || undefined,
              toDate: filters.toDate || undefined,
              status: "reserved",
              archive: filters.archive,
              payment: option.value !== "all" ? option.value : undefined,
              pageSize: filters.pageSize !== "10" ? filters.pageSize : undefined,
              sort: rawParams.sort ? filters.sort : undefined,
              direction: rawParams.sort ? filters.direction : undefined,
            });
            const active = filters.payment === option.value;

            return (
              <Link
                aria-current={active ? "page" : undefined}
                className={
                  "rounded-lg border px-3 py-1.5 text-xs font-bold transition " +
                  (active
                    ? "border-gold bg-gold-soft text-gold-dark"
                    : "border-border bg-white text-muted hover:border-gold hover:text-ink")
                }
                href={"/reservations?" + params.toString()}
                key={option.value}
              >
                {option.label}
              </Link>
            );
          })}
        </nav>
      )}

      {/* Supported query inputs: name="fromDate" name="toDate" */}
      <ReservationFilters
        key={search}
        initialFilters={{
          q: search,
          liveBatch: filters.liveBatch,
          fromDate: filters.fromDate,
          toDate: filters.toDate,
          status: filters.status,
          archive: filters.archive,
          payment: filters.payment,
          pageSize: filters.pageSize,
          sort: rawParams.sort ? filters.sort : undefined,
          direction: filters.direction,
        }}
      />

      {!error && customerGroups.length > 0 && (
        <section
          aria-label="Summary"
          className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border shadow-card md:grid-cols-4"
        >
          {[
            {
              label: "Customers",
              value: customerGroups.length.toLocaleString("en-PH"),
              note:
                summary.reservations.toLocaleString("en-PH") +
                " reservation" +
                (summary.reservations === 1 ? "" : "s"),
            },
            {
              label: isDeliveredView ? "Released value" : "Order total",
              value: formatCurrency(summary.amount),
            },
            {
              label: isDeliveredView ? "Downpayment applied" : "Paid / downpayment",
              value: formatCurrency(summary.paid),
            },
            {
              label: "Balance (COD)",
              value: formatCurrency(summary.balance),
              strong: true,
            },
          ].map((stat) => (
            <div
              className="bg-white px-4 py-3"
              key={stat.label}
            >
              <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-muted">
                {stat.label}
              </p>
              <p
                className={
                  "mt-1 tabular-nums text-lg " +
                  (stat.strong ? "font-bold text-gold-dark" : "font-semibold text-ink")
                }
              >
                {stat.value}
              </p>
              {stat.note && <p className="text-xs text-muted">{stat.note}</p>}
            </div>
          ))}
        </section>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 px-1 text-xs text-muted">
        <div>
          Showing <strong className="text-ink">{tableRowCount}</strong> of{" "}
          <strong className="text-ink">{customerGroups.length}</strong> customer
          {customerGroups.length === 1 ? "" : "s"}
          {reservationRecordCount !== tableRowCount && (
            <span> · {reservationRecordCount} reservations on this page</span>
          )}
          {summaryCapped && (
            <span className="text-amber-700">
              {" "}· Only the first 2,000 reservations are counted. Narrow the dates to see the rest.
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          {isAdmin && filters.archive === "archived" && (reservations?.length ?? 0) > 0 && (
            <ConfirmAction
              action={deleteAllArchivedReservations}
              appearance="compact-danger"
              confirmation="Are you sure you want to permanently delete ALL archived reservations? This cannot be undone."
              variant="danger"
            >
              Delete All Archived
            </ConfirmAction>
          )}
        </div>
      </div>

      <BulkSelectionProvider rows={bulkSelectionRows}>
      <section className="mt-3 overflow-hidden rounded-2xl border border-border bg-white shadow-card">
        {error ? (
          <div className="px-6 py-14 text-center text-sm text-red-700" role="alert">
            Reservations could not be loaded. Confirm the Phase 3 migration has
            been applied.
          </div>
        ) : !visibleCustomerGroups.length ? (
          (() => {
            const emptyConfig = getEmptyStateConfig(filters.status, filters.archive, canWrite, search);
            return (
              <EmptyState
                actionHref={emptyConfig.actionHref}
                actionLabel={emptyConfig.actionLabel}
                description={emptyConfig.description}
                title={emptyConfig.title}
              />
            );
          })()
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1100px] border-collapse text-left text-sm">
                <thead className="border-b border-border bg-canvas text-[11px] uppercase tracking-[0.12em] text-muted">
                  <tr>
                    {bulkEnabled && (
                      <th className="w-10 px-3 py-2.5 font-bold">
                        <BulkSelectAll />
                      </th>
                    )}
                    <th className="w-52 px-3 py-2.5 font-bold">
                      <SortLink activeColumn={sortColumn} column="customer_name" direction={filters.direction} pathname="/reservations" query={queryValues}>
                        Customer
                      </SortLink>
                    </th>
                    <th className="px-3 py-2.5 font-bold">
                      <span className="grid grid-cols-[minmax(0,1fr)_2.5rem_6.5rem] gap-x-3">
                        <span>Items</span>
                        <span className="text-center">Qty</span>
                        <span className="text-right">Amount</span>
                      </span>
                    </th>
                    <th className="px-3 py-2.5 text-right font-bold">Total</th>
                    <th className="px-3 py-2.5 text-right font-bold">Paid</th>
                    {isDeliveredView && (
                      <th className="px-3 py-2.5 text-right font-bold">Downpayment</th>
                    )}
                    <th className="px-3 py-2.5 text-right font-bold">Balance</th>
                    <th className="px-3 py-2.5 font-bold">Status</th>
                    <th className="px-3 py-2.5 font-bold">
                      <SortLink activeColumn={sortColumn} column={operationalDateColumn} direction={filters.direction} pathname="/reservations" query={queryValues}>
                        {operationalDateColumn === "paid_at"
                          ? "Paid"
                          : operationalDateColumn === "delivered_at"
                            ? "Delivered"
                            : operationalDateColumn === "cancelled_at"
                              ? "Cancelled"
                              : "Reserved"}
                      </SortLink>
                    </th>
                    <th className="px-3 py-2.5 text-right font-bold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {visibleCustomerGroups.map((group) => {
                    const primaryReservation = group.items[0];
                    const combinedItems = combinedItemsByGroup.get(group.key) ?? [];
                    const allSameStatus = group.items.every(
                      (r) => r.status === primaryReservation.status,
                    );
                    const allArchived = group.items.every((r) => Boolean(r.archived_at));
                    const allDelivered = group.items.every((r) => Boolean(r.delivered_at));
                    const partiallyPaid = isGroupPartiallyPaid(group);

                    const operationalDate =
                      operationalDateColumn === "paid_at"
                        ? primaryReservation.paid_at ?? primaryReservation.reserved_at
                        : operationalDateColumn === "delivered_at"
                          ? primaryReservation.delivered_at ?? primaryReservation.reserved_at
                          : operationalDateColumn === "cancelled_at"
                            ? primaryReservation.cancelled_at ?? primaryReservation.reserved_at
                            : latestItemDateByGroup.get(group.key) ??
                              primaryReservation.reserved_at;

                    return (
                      <tr className="align-top transition hover:bg-canvas/70" key={group.key}>
                        {bulkEnabled && (
                          <td className="px-3 py-3">
                            <BulkRowCheckbox
                              label={
                                "Select orders for " + group.customerName
                              }
                              value={group.items.map((reservation) => reservation.id)}
                            />
                          </td>
                        )}
                        <td className="px-3 py-3">
                          <Link
                            aria-label={"Open invoice for " + group.customerName}
                            className="font-semibold text-ink hover:text-gold-dark hover:underline"
                            href={invoiceHrefFor(group.customerName)}
                          >
                            {group.facebookName || group.customerName}
                          </Link>
                          {group.facebookName &&
                          normalizeCustomerPart(group.facebookName) !==
                            normalizeCustomerPart(group.customerName) ? (
                            <p className="mt-0.5 text-xs text-muted">
                              Customer: {group.customerName}
                            </p>
                          ) : !group.facebookName ? (
                            <p className="mt-0.5 text-xs text-muted">
                              {group.phone ?? "No Facebook / CS name"}
                            </p>
                          ) : null}
                          {group.items.length > 1 && (
                            <p className="mt-0.5 text-[11px] text-muted">
                              {group.items.length} reservations
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <ReservationItemCell items={combinedItems} />
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-semibold tabular-nums text-ink">
                          {formatCurrency(group.totalAmount)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums text-muted">
                          {formatCurrency(group.totalPaid)}
                        </td>
                        {isDeliveredView && (
                          <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums text-muted">
                            {formatCurrency(group.totalDownpayment)}
                          </td>
                        )}
                        <td className="whitespace-nowrap px-3 py-3 text-right font-bold tabular-nums text-ink">
                          {formatCurrency(group.totalBalance)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3">
                          {isDeliveredView ? (
                            <ReservationStatus
                              appearance="text"
                              archived={allArchived}
                              status="delivered"
                            />
                          ) : partiallyPaid ? (
                            <span className="text-sm font-bold text-sky-700">
                              Partially paid
                            </span>
                          ) : allSameStatus ? (
                            <ReservationStatus
                              appearance="text"
                              archived={allArchived}
                              delivered={allDelivered && filters.status !== "reserved"}
                              status={primaryReservation.status}
                            />
                          ) : (
                            <span className="text-sm font-bold text-stone-600">
                              Mixed
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-muted">
                          {formatManilaDateTime(operationalDate)}
                        </td>
                        <td className="px-3 py-3">
                          <GroupActions
                            canWrite={canWrite}
                            customerName={group.customerName}
                            editHrefFor={editHrefFor}
                            invoiceHref={invoiceHrefFor(group.customerName)}
                            isDeliveredView={isDeliveredView}
                            reservations={group.items}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {bulkEnabled && (
              <form
                action={bulkTransitionReservations}
                className="border-t border-border bg-canvas px-4 py-4 sm:px-5"
                id={BULK_RESERVATION_FORM_ID}
              >
                <div className="flex flex-col gap-3 md:flex-row md:items-center">
                  <p className="text-xs font-semibold text-muted md:mr-auto">
                    Bulk selection applies only to this visible page.
                  </p>
                  <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                    <input name="returnStatus" type="hidden" value={filters.status} />
                    <BulkSelectionCount />
                    {filters.archive === "active" &&
                      (filters.status === "reserved" ||
                      filters.status === "partially-paid") && (
                      <>
                        <BulkReviewButton destination="pay">
                          Record payments
                        </BulkReviewButton>
                        {isAdmin && (
                          <BulkSubmitButton
                            confirmation="Cancel {count} selected Reserved reservation(s)? Their virtual stock commitments will be released."
                            operation="cancel"
                            tone="danger"
                          >
                            Cancel Selected
                          </BulkSubmitButton>
                        )}
                      </>
                    )}
                    {filters.archive === "active" && filters.status === "paid" && (
                      <>
                        <BulkSubmitButton
                          confirmation="Mark {count} selected Paid reservation(s) as Delivered?"
                          operation="deliver"
                        >
                          Mark Selected as Delivered
                        </BulkSubmitButton>
                        {isAdmin && (
                          <BulkReviewButton destination="revert" tone="danger">
                            Revert Selected to Reserved
                          </BulkReviewButton>
                        )}
                      </>
                    )}
                    {isAdmin && filters.archive === "archived" && (
                      <BulkSubmitButton
                        confirmation="Permanently delete {count} selected reservation(s), including their payments and releases? This cannot be undone."
                        operation="delete"
                        tone="danger"
                      >
                        Delete Permanently
                      </BulkSubmitButton>
                    )}
                    <BulkSelectionMessage />
                  </div>
                </div>
              </form>
            )}
            <Pagination page={filters.page} pageCount={pageCount} pathname="/reservations" query={queryValues} />
          </>
        )}
      </section>
      </BulkSelectionProvider>
    </div>
  );
}
