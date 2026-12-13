import { ReservationStatus } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PHONE_REGEX } from '../../auth/dto/auth.dto';
import { PaginationQueryDto } from '../../common/utils/pagination';
import { ToBoolean } from '../../common/decorators';

/** US-4 AC1: số khách mỗi lượt đặt bàn 1-12 */
export const MAX_PARTY_SIZE = 12;
const BOOKING_TIME_WITH_ZONE = /T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

export class AvailabilityQueryDto {
  @IsInt()
  branchId: number;

  /** Thời điểm đến, ISO 8601 có múi giờ, vd: 2026-10-20T19:00:00+07:00 */
  @IsDateString({ strict: true })
  @Matches(BOOKING_TIME_WITH_ZONE, { message: 'Thời gian phải có giờ và múi giờ' })
  startAt: string;

  @IsInt()
  @Min(1)
  @Max(MAX_PARTY_SIZE, { message: `Số khách tối đa ${MAX_PARTY_SIZE} người` })
  partySize: number;

  @IsOptional()
  @IsInt()
  zoneId?: number;

  /** Vị trí mong muốn: INDOOR, OUTDOOR, VIP... (FR-01) */
  @IsOptional()
  @IsString()
  locationType?: string;
}

export class CreateReservationDto extends AvailabilityQueryDto {
  /** Chọn bàn cụ thể (tùy chọn) */
  @IsOptional()
  @IsInt()
  tableId?: number;

  @Transform(({ obj }) => typeof obj.customerName === 'string' ? obj.customerName.trim() : obj.customerName)
  @IsString()
  @Matches(/\p{L}/u, { message: 'Tên khách hàng phải chứa ít nhất một chữ cái' })
  @MaxLength(100)
  customerName: string;

  @Matches(PHONE_REGEX, { message: 'Số điện thoại không hợp lệ' })
  customerPhone: string;

  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.trim() || undefined : value)
  @MaxLength(160)
  @IsEmail()
  customerEmail?: string;

  /** FR-03: BIRTHDAY, VEGETARIAN, ALLERGY, KIDS, WHEELCHAIR... */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  specialRequests?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class GuestLookupQueryDto {
  /** Khách vãng lai cần nhập SĐT đã dùng khi đặt để xem / sửa / hủy */
  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @ToBoolean()
  @IsBoolean()
  qr?: boolean;
}

export class UpdateReservationDto {
  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(BOOKING_TIME_WITH_ZONE, { message: 'Thời gian phải có giờ và múi giờ' })
  startAt?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_PARTY_SIZE, { message: `Số khách tối đa ${MAX_PARTY_SIZE} người` })
  partySize?: number;

  @IsOptional()
  @IsInt()
  zoneId?: number;

  @IsOptional()
  @IsString()
  locationType?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  specialRequests?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class StaffUpdateReservationDto extends UpdateReservationDto {
  @IsOptional()
  @IsInt()
  tableId?: number;
}

export class CancelReservationDto {
  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class DepositDto {
  @IsOptional()
  @IsString()
  phone?: string;

  @IsIn(['ONLINE', 'E_WALLET', 'BANK_TRANSFER'])
  method: 'ONLINE' | 'E_WALLET' | 'BANK_TRANSFER';
}

export class MockPaymentConfirmDto {
  /** true = thanh toán thành công, false = thất bại */
  @ToBoolean()
  @IsBoolean()
  success: boolean;
}

export class ListReservationsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsInt()
  branchId?: number;

  /** Một ngày cụ thể YYYY-MM-DD (giờ địa phương) */
  @IsOptional()
  @IsString()
  date?: string;

  @IsOptional()
  @IsString()
  from?: string;

  @IsOptional()
  @IsString()
  to?: string;

  @IsOptional()
  @IsEnum(ReservationStatus)
  status?: ReservationStatus;

  /** Tìm theo mã, tên, SĐT */
  @IsOptional()
  @IsString()
  search?: string;
}

export class ConfirmReservationDto {
  @IsOptional()
  @IsInt()
  tableId?: number;
}

export class RejectReservationDto {
  /** US-11 AC2: bắt buộc lý do; chỉ có khoảng trắng coi như chưa nhập */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'Vui lòng nhập lý do từ chối' })
  @MaxLength(300)
  reason: string;
}

export class CheckInByCodeDto {
  /** Mã đặt bàn (quét từ QR) */
  @IsString()
  @IsNotEmpty()
  code: string;
}
