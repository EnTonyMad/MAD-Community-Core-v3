export type ChronicleDatePrecisionDto = 'day' | 'month' | 'year';
export type ChronicleEntryStatusDto = 'published' | 'archived';

export interface ChronicleLocaleTextDto {
  readonly ru: string;
  readonly uk: string;
  readonly en: string;
}

export interface ChronicleEntryDto {
  readonly id: string;
  readonly eventDate: string;
  readonly datePrecision: ChronicleDatePrecisionDto;
  readonly title: ChronicleLocaleTextDto;
  readonly summary: ChronicleLocaleTextDto;
  readonly sourceNote: string | null;
  readonly status: ChronicleEntryStatusDto;
  readonly revision: number;
  readonly updatedAt: string;
}

export interface CommunityChroniclePermissionsDto {
  readonly canEdit: boolean;
}

export interface CommunityChronicleListResponseDto {
  readonly status: 'ready' | 'empty';
  readonly items: readonly ChronicleEntryDto[];
  readonly permissions: CommunityChroniclePermissionsDto;
}

export interface CommunityChronicleCreateRequestDto {
  readonly eventDate: string;
  readonly datePrecision: ChronicleDatePrecisionDto;
  readonly title: ChronicleLocaleTextDto;
  readonly summary: ChronicleLocaleTextDto;
  readonly sourceNote?: string | null;
}

export interface CommunityChronicleUpdateRequestDto {
  readonly expectedRevision: number;
  readonly eventDate?: string;
  readonly datePrecision?: ChronicleDatePrecisionDto;
  readonly title?: ChronicleLocaleTextDto;
  readonly summary?: ChronicleLocaleTextDto;
  readonly sourceNote?: string | null;
  readonly status?: ChronicleEntryStatusDto;
  readonly reason?: string;
}

export interface CommunityChronicleMutationResponseDto {
  readonly status: 'created' | 'updated';
  readonly item: ChronicleEntryDto;
}

export interface CommunityChronicleErrorDto {
  readonly status: 'restricted' | 'invalid' | 'not_found' | 'conflict' | 'unavailable';
  readonly error: string;
}
