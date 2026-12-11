import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, In, Repository } from 'typeorm';
import { TravelPackage } from '../entities/travel-package.entity';
import { CreateTravelPackageDto, UpdateTravelPackageDto } from '../dto/crm.dto';

export interface PackageFilterOptions {
  category?: string;
  search?: string;
  destination?: string;
  activeOnly?: boolean;
  maxBudget?: number;
  take?: number;
  skip?: number;
}

@Injectable()
export class TravelPackagesService {
  constructor(
    @InjectRepository(TravelPackage, 'data')
    private readonly pkgRepo: Repository<TravelPackage>,
  ) {}

  async list(filters: PackageFilterOptions) {
    const qb = this.pkgRepo.createQueryBuilder('p').where('p.deletedAt IS NULL');

    if (filters.activeOnly) {
      qb.andWhere('p.isActive = :active', { active: true });
    }
    if (filters.category && filters.category !== 'all') {
      qb.andWhere('p.category = :category', { category: filters.category });
    }
    if (filters.destination) {
      qb.andWhere('LOWER(p.destination) LIKE :dest', { dest: `%${filters.destination.toLowerCase()}%` });
    }
    if (typeof filters.maxBudget === 'number' && filters.maxBudget > 0) {
      qb.andWhere('(p.pricePerPerson <= :mb OR p.startingPrice <= :mb)', { mb: filters.maxBudget });
    }
    if (filters.search?.trim()) {
      const s = `%${filters.search.trim().toLowerCase()}%`;
      qb.andWhere(
        '(LOWER(p.name) LIKE :s OR LOWER(p.destination) LIKE :s OR LOWER(p.packageCode) LIKE :s OR LOWER(p.country) LIKE :s)',
        { s },
      );
    }

    qb.orderBy('p.featured', 'DESC')
      .addOrderBy('p.createdAt', 'DESC')
      .take(filters.take || 50)
      .skip(filters.skip || 0);

    const [items, total] = await qb.getManyAndCount();
    return { items, total };
  }

  async findById(id: string, incrementView = false): Promise<TravelPackage> {
    const pkg = await this.pkgRepo.findOne({ where: { id, deletedAt: IsNull() } });
    if (!pkg) throw new NotFoundException('Travel package not found');
    if (incrementView) {
      pkg.viewCount = (pkg.viewCount || 0) + 1;
      await this.pkgRepo.save(pkg);
    }
    return pkg;
  }

  async create(dto: CreateTravelPackageDto): Promise<TravelPackage> {
    const packageCode = dto.packageCode?.trim() || `OT-${Date.now().toString().slice(-6)}`;
    return this.pkgRepo.save(
      this.pkgRepo.create({
        ...dto,
        packageCode,
        category: dto.category || 'Domestic Packages',
        currency: dto.currency || 'INR',
        childPrice: dto.childPrice ?? 0,
        availableDates: dto.availableDates || [],
        inclusions: dto.inclusions || [],
        exclusions: dto.exclusions || [],
        durationOptions: dto.durationOptions || [],
        packageHighlights: dto.packageHighlights || {},
        itinerary: dto.itinerary || [],
        images: dto.images || [],
        featured: dto.featured ?? false,
        availability: dto.availability || 'available',
        isActive: dto.isActive ?? true,
      }),
    );
  }

  async update(id: string, dto: Partial<UpdateTravelPackageDto>): Promise<TravelPackage> {
    const pkg = await this.findById(id);
    Object.assign(pkg, dto);
    return this.pkgRepo.save(pkg);
  }

  async duplicate(id: string): Promise<TravelPackage> {
    const src = await this.findById(id);
    const copy = this.pkgRepo.create({
      ...src,
      id: undefined,
      packageCode: `${src.packageCode}-COPY-${Date.now().toString().slice(-4)}`,
      name: `${src.name} (Copy)`,
      viewCount: 0,
      quoteCount: 0,
      bookingCount: 0,
      createdAt: undefined,
      updatedAt: undefined,
    });
    return this.pkgRepo.save(copy);
  }

  async softDelete(id: string): Promise<void> {
    const pkg = await this.findById(id);
    pkg.deletedAt = new Date();
    pkg.isActive = false;
    await this.pkgRepo.save(pkg);
  }

  /**
   * Dynamic database package matching for AI Travel Package Inquiry Assistant.
   */
  async matchPackagesForAi(criteria: {
    destination?: string | null;
    budget?: number | null;
    days?: number | null;
    hotelPreference?: string | null;
    category?: string | null;
  }): Promise<TravelPackage[]> {
    const qb = this.pkgRepo
      .createQueryBuilder('p')
      .where('p.deletedAt IS NULL AND p.isActive = :active', { active: true });

    if (criteria.destination?.trim()) {
      const d = `%${criteria.destination.trim().toLowerCase()}%`;
      qb.andWhere(
        '(LOWER(p.destination) LIKE :d OR LOWER(p.country) LIKE :d OR LOWER(p.state) LIKE :d OR LOWER(p.city) LIKE :d OR LOWER(p.name) LIKE :d)',
        { d },
      );
    }
    if (criteria.category?.trim()) {
      qb.andWhere('LOWER(p.category) LIKE :cat', { cat: `%${criteria.category.trim().toLowerCase()}%` });
    }

    const candidates = await qb.orderBy('p.featured', 'DESC').addOrderBy('p.startingPrice', 'ASC').take(20).getMany();

    if (candidates.length === 0) {
      return [];
    }

    // Score candidates by budget, duration, and hotel preference
    const scored = candidates.map(pkg => {
      let score = pkg.featured ? 2 : 0;
      if (criteria.budget && criteria.budget > 0) {
        const price = pkg.pricePerPerson || pkg.startingPrice;
        if (price <= criteria.budget * 1.15) score += 3;
        else if (price <= criteria.budget * 1.35) score += 1;
      }
      if (criteria.days && criteria.days > 0) {
        if (Math.abs(pkg.days - criteria.days) <= 1) score += 2;
      }
      if (criteria.hotelPreference && pkg.hotelCategory) {
        if (pkg.hotelCategory.toLowerCase().includes(criteria.hotelPreference.toLowerCase())) score += 2;
      }
      return { pkg, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 5).map(s => s.pkg);
  }

  /**
   * Exact active package counts from the database (total, domestic, international, corporate).
   */
  async getTotalPackageCount(): Promise<{
    total: number;
    domestic: number;
    international: number;
    corporate: number;
  }> {
    const all = await this.pkgRepo.find({
      where: { deletedAt: IsNull(), isActive: true },
      select: { id: true, category: true, country: true },
    });
    let domestic = 0;
    let international = 0;
    let corporate = 0;
    for (const p of all) {
      const cat = (p.category || '').toLowerCase();
      if (cat.includes('corporate')) corporate++;
      else if (cat.includes('international') || (p.country && p.country.toLowerCase() !== 'india')) international++;
      else domestic++;
    }
    return { total: all.length, domestic, international, corporate };
  }

  /**
   * Paginated list of all active travel packages without artificial 1-3 caps.
   */
  async getAllActivePackages(page = 1, pageSize = 8): Promise<{
    items: TravelPackage[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  }> {
    const safePage = Math.max(1, page);
    const safeSize = Math.min(25, Math.max(1, pageSize));
    const [items, total] = await this.pkgRepo.findAndCount({
      where: { deletedAt: IsNull(), isActive: true },
      order: { featured: 'DESC', startingPrice: 'ASC', name: 'ASC' },
      take: safeSize,
      skip: (safePage - 1) * safeSize,
    });
    return {
      items,
      total,
      page: safePage,
      pageSize: safeSize,
      totalPages: Math.max(1, Math.ceil(total / safeSize)),
    };
  }

  /**
   * All active packages for a destination (paginated).
   */
  async getPackagesByDestination(destination: string, page = 1, pageSize = 8): Promise<{
    items: TravelPackage[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  }> {
    const safePage = Math.max(1, page);
    const safeSize = Math.min(25, Math.max(1, pageSize));
    const d = `%${destination.trim().toLowerCase()}%`;
    const [items, total] = await this.pkgRepo
      .createQueryBuilder('p')
      .where('p.deletedAt IS NULL AND p.isActive = :active', { active: true })
      .andWhere(
        '(LOWER(p.destination) LIKE :d OR LOWER(p.country) LIKE :d OR LOWER(p.state) LIKE :d OR LOWER(p.city) LIKE :d OR LOWER(p.name) LIKE :d)',
        { d },
      )
      .orderBy('p.featured', 'DESC')
      .addOrderBy('p.startingPrice', 'ASC')
      .take(safeSize)
      .skip((safePage - 1) * safeSize)
      .getManyAndCount();
    return {
      items,
      total,
      page: safePage,
      pageSize: safeSize,
      totalPages: Math.max(1, Math.ceil(total / safeSize)),
    };
  }

  /**
   * All active packages for a category (e.g. Domestic Packages, International Packages, Corporate Travel).
   */
  async getPackagesByCategory(category: string, page = 1, pageSize = 8): Promise<{
    items: TravelPackage[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  }> {
    const safePage = Math.max(1, page);
    const safeSize = Math.min(25, Math.max(1, pageSize));
    const [items, total] = await this.pkgRepo
      .createQueryBuilder('p')
      .where('p.deletedAt IS NULL AND p.isActive = :active', { active: true })
      .andWhere('LOWER(p.category) LIKE :cat', { cat: `%${category.trim().toLowerCase()}%` })
      .orderBy('p.featured', 'DESC')
      .addOrderBy('p.startingPrice', 'ASC')
      .take(safeSize)
      .skip((safePage - 1) * safeSize)
      .getManyAndCount();
    return {
      items,
      total,
      page: safePage,
      pageSize: safeSize,
      totalPages: Math.max(1, Math.ceil(total / safeSize)),
    };
  }

  /**
   * Retrieve complete verified details of a single package by ID, packageCode, or fuzzy name.
   */
  async getPackageDetails(queryOrId: string): Promise<TravelPackage | null> {
    const q = queryOrId.trim();
    if (!q) return null;
    const exact = await this.pkgRepo.findOne({
      where: [
        { id: q, deletedAt: IsNull(), isActive: true },
        { packageCode: q, deletedAt: IsNull(), isActive: true },
      ],
    });
    if (exact) return exact;
    return this.pkgRepo
      .createQueryBuilder('p')
      .where('p.deletedAt IS NULL AND p.isActive = :active', { active: true })
      .andWhere('(LOWER(p.name) LIKE :q OR LOWER(p.packageCode) LIKE :q)', { q: `%${q.toLowerCase()}%` })
      .orderBy('p.featured', 'DESC')
      .getOne();
  }

  /**
   * Flexible AI package search supporting maxPriceInr, limit, and pagination without artificial 1-3 caps.
   */
  async searchPackagesForAi(criteria: {
    destination?: string | null;
    budget?: number | null;
    maxPriceInr?: number | null;
    days?: number | null;
    hotelPreference?: string | null;
    category?: string | null;
    limit?: number;
    page?: number;
  }): Promise<{
    items: TravelPackage[];
    total: number;
    page: number;
    totalPages: number;
  }> {
    const safePage = Math.max(1, criteria.page || 1);
    const safeLimit = Math.min(25, Math.max(1, criteria.limit || 8));
    const qb = this.pkgRepo
      .createQueryBuilder('p')
      .where('p.deletedAt IS NULL AND p.isActive = :active', { active: true });

    if (criteria.destination?.trim()) {
      const d = `%${criteria.destination.trim().toLowerCase()}%`;
      qb.andWhere(
        '(LOWER(p.destination) LIKE :d OR LOWER(p.country) LIKE :d OR LOWER(p.state) LIKE :d OR LOWER(p.city) LIKE :d OR LOWER(p.name) LIKE :d)',
        { d },
      );
    }
    if (criteria.category?.trim()) {
      qb.andWhere('LOWER(p.category) LIKE :cat', { cat: `%${criteria.category.trim().toLowerCase()}%` });
    }
    if (typeof criteria.maxPriceInr === 'number' && criteria.maxPriceInr > 0) {
      qb.andWhere('(p.startingPrice <= :maxP OR p.pricePerPerson <= :maxP)', { maxP: criteria.maxPriceInr });
    }

    const allMatches = await qb.orderBy('p.featured', 'DESC').addOrderBy('p.startingPrice', 'ASC').getMany();
    const total = allMatches.length;
    if (total === 0) {
      return { items: [], total: 0, page: safePage, totalPages: 1 };
    }

    const scored = allMatches.map(pkg => {
      let score = pkg.featured ? 2 : 0;
      const targetBudget = criteria.maxPriceInr || criteria.budget;
      if (targetBudget && targetBudget > 0) {
        const price = pkg.pricePerPerson || pkg.startingPrice;
        if (price <= targetBudget) score += 4;
        else if (price <= targetBudget * 1.15) score += 2;
      }
      if (criteria.days && criteria.days > 0 && Math.abs(pkg.days - criteria.days) <= 1) {
        score += 2;
      }
      if (criteria.hotelPreference && pkg.hotelCategory?.toLowerCase().includes(criteria.hotelPreference.toLowerCase())) {
        score += 2;
      }
      return { pkg, score };
    });

    scored.sort((a, b) => b.score - a.score || a.pkg.startingPrice - b.pkg.startingPrice);
    const start = (safePage - 1) * safeLimit;
    return {
      items: scored.slice(start, start + safeLimit).map(s => s.pkg),
      total,
      page: safePage,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
    };
  }

  async importFromCsv(csvText: string): Promise<{ imported: number; skipped: number; errors: string[] }> {
    const lines = csvText
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean);
    if (lines.length < 2) {
      return { imported: 0, skipped: 0, errors: ['CSV must have a header row and at least one data row'] };
    }

    const parseRow = (line: string): string[] => {
      const out: string[] = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (ch === ',' && !inQuotes) {
          out.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
      out.push(cur.trim());
      return out;
    };

    const headers = parseRow(lines[0]).map(h => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
    let imported = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (let idx = 1; idx < lines.length; idx++) {
      const cols = parseRow(lines[idx]);
      const get = (key: string) => {
        const i = headers.indexOf(key.toLowerCase());
        return i >= 0 ? cols[i] || '' : '';
      };

      const name = get('name') || get('packagename');
      const destination = get('destination');
      if (!name || !destination) {
        skipped++;
        errors.push(`Row ${idx + 1}: missing name or destination`);
        continue;
      }

      const packageCode =
        get('packagecode') ||
        `PKG-${destination.slice(0, 3).toUpperCase()}-${Date.now().toString().slice(-4)}-${idx}`;

      const existing = await this.pkgRepo.findOne({ where: { packageCode } });
      if (existing && !existing.deletedAt) {
        skipped++;
        continue;
      }

      const days = Math.max(1, Number(get('days')) || 3);
      const nights = Math.max(0, Number(get('nights')) || days - 1);
      const startingPrice = Number(get('startingprice') || get('price')) || 0;
      const pricePerPerson = Number(get('priceperperson') || get('price') || startingPrice) || 0;

      const inclusionsRaw = get('inclusions');
      const exclusionsRaw = get('exclusions');
      const itineraryRaw = get('itinerary');

      try {
        const pkg = existing
          ? Object.assign(existing, {
              name,
              destination,
              country: get('country') || null,
              category: get('category') || 'Domestic Packages',
              duration: get('duration') || `${nights} Nights / ${days} Days`,
              days,
              nights,
              startingPrice,
              pricePerPerson,
              hotelCategory: get('hotelcategory') || null,
              meals: get('meals') || null,
              description: get('description') || null,
              inclusions: inclusionsRaw ? inclusionsRaw.split('|').map(s => s.trim()).filter(Boolean) : [],
              exclusions: exclusionsRaw ? exclusionsRaw.split('|').map(s => s.trim()).filter(Boolean) : [],
              itinerary: itineraryRaw
                ? itineraryRaw.split('|').map((s, i) => ({ day: i + 1, title: s.trim(), description: s.trim() }))
                : [],
              isActive: true,
              deletedAt: null,
              updatedAt: new Date(),
            })
          : this.pkgRepo.create({
          packageCode,
          name,
          destination,
          country: get('country') || null,
          category: get('category') || 'Domestic Packages',
          duration: get('duration') || `${nights} Nights / ${days} Days`,
          days,
          nights,
          startingPrice,
          pricePerPerson,
          hotelCategory: get('hotelcategory') || null,
          meals: get('meals') || null,
          description: get('description') || null,
          inclusions: inclusionsRaw ? inclusionsRaw.split('|').map(s => s.trim()).filter(Boolean) : [],
          exclusions: exclusionsRaw ? exclusionsRaw.split('|').map(s => s.trim()).filter(Boolean) : [],
          itinerary: itineraryRaw
            ? itineraryRaw.split('|').map((s, i) => ({ day: i + 1, title: s.trim(), description: s.trim() }))
            : [],
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        await this.pkgRepo.save(pkg);
        imported++;
      } catch (err) {
        skipped++;
        errors.push(`Row ${idx + 1}: ${err instanceof Error ? err.message : 'Save failed'}`);
      }
    }

    return { imported, skipped, errors };
  }

  async bulkAction(ids: string[], action: 'activate' | 'deactivate' | 'delete'): Promise<{ affected: number }> {
    if (!Array.isArray(ids) || ids.length === 0) return { affected: 0 };
    if (action === 'activate') {
      const res = await this.pkgRepo.update({ id: In(ids), deletedAt: IsNull() }, { isActive: true });
      return { affected: res.affected || 0 };
    }
    if (action === 'deactivate') {
      const res = await this.pkgRepo.update({ id: In(ids), deletedAt: IsNull() }, { isActive: false });
      return { affected: res.affected || 0 };
    }
    const res = await this.pkgRepo.update({ id: In(ids), deletedAt: IsNull() }, { deletedAt: new Date(), isActive: false });
    return { affected: res.affected || 0 };
  }
}
