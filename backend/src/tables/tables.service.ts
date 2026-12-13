import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TableStatus } from '@prisma/client';
import { assertBranchAccess } from '../common/utils/branch-scope';
import type { AuthUser } from '../common/types/auth-user';
import { addMinutes } from '../common/utils/time';
import { AuditService } from '../core/audit.service';
import { SettingsService } from '../core/settings.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { MergeTablesDto } from './dto/tables.dto';
import { TableSessionsService } from './table-sessions.service';

/**
 * Trạng thái bàn được phép đổi thủ công.
 * OCCUPIED được đặt khi bàn nhận đơn đầu tiên; thanh toán sẽ đóng phiên và trả bàn về AVAILABLE.
 */
const ALLOWED_TRANSITIONS: Record<TableStatus, TableStatus[]> = {
  AVAILABLE: ['RESERVED'],
  RESERVED: ['AVAILABLE'],
  CLEANING: ['AVAILABLE'],
  OCCUPIED: [],
};

@Injectable()
export class TablesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: TableSessionsService,
    private readonly settings: SettingsService,
    private readonly realtime: RealtimeService,
    private readonly audit: AuditService,
  ) {}

  /**
   * FR-WAT-02: sơ đồ bàn theo khu vực với trạng thái:
   * Hiển thị bàn Trống hoặc Đang có khách; lịch đặt được hiển thị riêng.
   */
  async floorPlan(branchId: number) {
    const policy = await this.settings.get('reservationPolicy');
    const now = new Date();
    const [zones, openSessions, reservations] = await Promise.all([
      this.prisma.zone.findMany({
        where: { branchId, isActive: true },
        orderBy: { sortOrder: 'asc' },
        include: { tables: { where: { isActive: true }, orderBy: { code: 'asc' } } },
      }),
      this.prisma.tableSession.findMany({
        where: { branchId, status: 'OPEN' },
        include: {
          customer: { select: { fullName: true } },
          orders: { select: { items: { select: { status: true, quantity: true } } } },
          _count: { select: { bills: true } },
          serviceRequests: { where: { status: 'OPEN' }, select: { id: true, type: true, priority: true } },
        },
      }),
      this.prisma.reservation.findMany({
        where: {
          branchId,
          tableId: { not: null },
          status: { in: ['CONFIRMED', 'PENDING'] },
          startAt: { gte: addMinutes(now, -policy.maxHoldMinutes) },
        },
        orderBy: { startAt: 'asc' },
      }),
    ]);

    const sessionByTable = new Map(openSessions.map((s) => [s.tableId, s]));
    const nextReservation = new Map<number, (typeof reservations)[number]>();
    for (const r of reservations) if (r.tableId && !nextReservation.has(r.tableId)) nextReservation.set(r.tableId, r);
    const summary: Record<string, number> = { AVAILABLE: 0, OCCUPIED: 0 };

    const result = zones.map((zone) => ({
      id: zone.id,
      name: zone.name,
      locationType: zone.locationType,
      tables: zone.tables.map(({ qrToken: _q, ...t }) => {
        const session = sessionByTable.get(t.mergedIntoId ?? t.id);
        const next = nextReservation.get(t.id);
        let displayStatus: TableStatus = t.status === 'CLEANING' || t.status === 'RESERVED' ? 'AVAILABLE' : t.status;
        if (t.mergedIntoId) displayStatus = 'OCCUPIED';
        else if (next?.status === 'CONFIRMED') displayStatus = 'OCCUPIED';
        summary[displayStatus]++;
        const items = session?.orders.flatMap((o) => o.items) ?? [];
        return {
          ...t,
          displayStatus,
          session: session
            ? {
                id: session.id,
                guestCount: session.guestCount,
                openedAt: session.openedAt,
                customerName: session.customer?.fullName ?? null,
                canClose: !session.orders.length && !session._count.bills,
                pendingItems: items.filter((i) => ['PENDING', 'RECEIVED', 'PREPARING'].includes(i.status)).length,
                readyItems: items.filter((i) => i.status === 'READY').length,
                openRequests: session.serviceRequests,
              }
            : null,
          upcomingReservation: next
            ? {
                id: next.id,
                code: next.code,
                customerName: next.customerName,
                customerPhone: next.customerPhone,
                partySize: next.partySize,
                startAt: next.startAt,
                status: next.status,
              }
            : null,
        };
      }),
    }));
    return { branchId, generatedAt: now, summary, zones: result };
  }

  /** FR-WAT-11, US-9 AC1: cập nhật trạng thái bàn (vd: Đang dọn dẹp -> Trống) */
  async updateStatus(user: AuthUser, tableId: number, status: TableStatus) {
    const table = await this.prisma.diningTable.findUnique({ where: { id: tableId } });
    if (!table) throw new NotFoundException('Không tìm thấy bàn');
    assertBranchAccess(user, table.branchId);
    if (table.status === status) return table;
    if (status === 'OCCUPIED') {
      throw new BadRequestException('Bàn tự chuyển sang Đang có khách khi có đơn đầu tiên hoặc khi check-in');
    }
    if (table.status === 'OCCUPIED' || (await this.sessions.findOpenSessionWithOrders(tableId))) {
      throw new ConflictException('Bàn đang có khách, cần thanh toán trước');
    }
    if (!ALLOWED_TRANSITIONS[table.status].includes(status)) {
      throw new BadRequestException(`Không thể chuyển từ ${table.status} sang ${status}`);
    }
    // Phiên mở do khách quét QR nhưng chưa gọi món thì đóng lại
    const updated = await this.prisma.$transaction(async (tx) => {
      const session = await this.sessions.closeEmptySessions(tableId, tx);
      const changed = await tx.diningTable.updateMany({
        where: { id: tableId, status: table.status },
        data: { status },
      });
      if (!changed.count) throw new ConflictException('Trạng thái bàn vừa thay đổi, hãy tải lại sơ đồ');
      if (status === 'AVAILABLE' && session?.reservationId) {
        await tx.reservation.updateMany({
          where: { id: session.reservationId, qrRevokedAt: null },
          data: { qrRevokedAt: new Date() },
        });
      }
      return tx.diningTable.findUniqueOrThrow({ where: { id: tableId } });
    });
    await this.sessions.emitTable(tableId);
    return updated;
  }

  /** FR-WAT-07: gộp bàn cho đoàn khách lớn */
  async merge(user: AuthUser, dto: MergeTablesDto) {
    if (dto.tableIds.includes(dto.targetTableId)) throw new BadRequestException('Danh sách gộp chứa bàn chính');
    const tables = await this.prisma.diningTable.findMany({
      where: { id: { in: [dto.targetTableId, ...dto.tableIds] } },
      include: { mergedTables: { select: { id: true } } },
    });
    const target = tables.find((t) => t.id === dto.targetTableId);
    if (!target || tables.length !== dto.tableIds.length + 1) throw new NotFoundException('Có bàn không tồn tại');
    assertBranchAccess(user, target.branchId);
    if (target.mergedIntoId) throw new BadRequestException(`Bàn ${target.code} đang được gộp vào bàn khác`);
    for (const t of tables) {
      if (t.id === target.id) continue;
      if (t.branchId !== target.branchId || !t.isActive) throw new BadRequestException(`Bàn ${t.code} không hợp lệ`);
      if (t.mergedIntoId || t.mergedTables.length) throw new ConflictException(`Bàn ${t.code} đang trong nhóm gộp khác`);
    }

    const { session: targetSession } = await this.sessions.openForTable(target.id, { openedById: user.id });
    for (const source of tables.filter((t) => t.id !== target.id)) {
      const srcSession = await this.sessions.findOpenSession(source.id);
      if (srcSession) {
        const bills = await this.prisma.bill.count({
          where: { sessionId: srcSession.id, status: { in: ['OPEN', 'SPLIT', 'PAID'] } },
        });
        if (bills) throw new ConflictException(`Bàn ${source.code} đã có hóa đơn, không thể gộp`);
        await this.prisma.$transaction(async (tx) => {
          for (const id of [srcSession.id, targetSession.id].sort((a, b) => a - b)) {
            await this.sessions.lockOpenSession(tx, id);
          }
          await tx.order.updateMany({ where: { sessionId: srcSession.id }, data: { sessionId: targetSession.id } });
          await tx.serviceRequest.updateMany({
            where: { sessionId: srcSession.id },
            data: { sessionId: targetSession.id },
          });
          await tx.cartItem.updateMany({ where: { sessionId: srcSession.id }, data: { sessionId: targetSession.id } });
          await tx.tableSession.update({
            where: { id: targetSession.id },
            data: { guestCount: { increment: srcSession.guestCount } },
          });
          await tx.tableSession.update({
            where: { id: srcSession.id },
            data: { status: 'CLOSED', closedAt: new Date() },
          });
          await tx.diningTable.update({ where: { id: source.id }, data: { mergedIntoId: target.id, status: 'OCCUPIED' } });
        });
        this.realtime.toSession(srcSession.token, 'session.merged', {
          intoSessionToken: targetSession.token,
          tableCode: target.code,
        });
      } else {
        await this.prisma.$transaction(async (tx) => {
          await this.sessions.lockOpenSession(tx, targetSession.id);
          await tx.diningTable.update({ where: { id: source.id }, data: { mergedIntoId: target.id, status: 'OCCUPIED' } });
        });
      }
    }
    await this.audit.log({
      userId: user.id,
      action: 'table.merge',
      entity: 'DiningTable',
      entityId: target.id,
      data: { tableIds: dto.tableIds },
    });
    this.realtime.toBranchStaff(target.branchId, 'floor.updated', { branchId: target.branchId });
    return this.sessions.detail({ id: targetSession.id });
  }

  /** Tách một bàn ra khỏi nhóm gộp */
  async unmerge(user: AuthUser, tableId: number) {
    const table = await this.prisma.diningTable.findUnique({ where: { id: tableId } });
    if (!table) throw new NotFoundException('Không tìm thấy bàn');
    assertBranchAccess(user, table.branchId);
    if (!table.mergedIntoId) throw new BadRequestException('Bàn này không nằm trong nhóm gộp');
    const updated = await this.prisma.diningTable.update({
      where: { id: tableId },
      data: { mergedIntoId: null, status: 'AVAILABLE' },
    });
    await this.audit.log({
      userId: user.id,
      action: 'table.unmerge',
      entity: 'DiningTable',
      entityId: tableId,
      data: { from: table.mergedIntoId },
    });
    this.realtime.toBranchStaff(table.branchId, 'floor.updated', { branchId: table.branchId });
    return updated;
  }
}
