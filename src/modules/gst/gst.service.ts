import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CreditNoteStatus, Prisma } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { VENDORA_CONSTANTS } from '../../common/constants/business.constants';
import { getIndianFinancialYear } from '../../common/utils/financial.util';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

@Injectable()
export class GstService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * PRD §9.3: Issues an immutable, seller-specific financial-year sequenced invoice per SellerOrder.
   */
  async issueInvoiceForSellerOrder(
    sellerOrderId: string,
    tx?: Prisma.TransactionClient,
  ) {
    const execute = async (client: Prisma.TransactionClient) => {
      const existing = await client.invoice.findUnique({
        where: { sellerOrderId },
      });
      if (existing) return existing;

      const order = await client.sellerOrder.findUnique({
        where: { id: sellerOrderId },
        include: {
          seller: true,
          checkoutOrder: { include: { customer: true } },
          items: true,
        },
      });
      if (!order) throw new NotFoundException('Seller order not found');

      const fy = getIndianFinancialYear();

      // Lock seller row to serialize per-seller per-FY invoice numbering
      await client.$queryRaw`SELECT id FROM "Seller" WHERE id = ${order.sellerId}::uuid FOR UPDATE`;

      const last = await client.invoice.findFirst({
        where: { sellerId: order.sellerId, financialYear: fy },
        orderBy: { sequenceNumber: 'desc' },
      });
      const seq = (last?.sequenceNumber ?? 0) + 1;
      const sellerCode = order.sellerId.slice(0, 6).toUpperCase();
      const invoiceNumber = `INV-${sellerCode}-${fy}-${String(seq).padStart(5, '0')}`;

      const taxableTotalPaise = order.items.reduce(
        (s, i) => s + i.taxableValuePaise,
        0,
      );
      const cgstTotalPaise = order.items.reduce((s, i) => s + i.cgstPaise, 0);
      const sgstTotalPaise = order.items.reduce((s, i) => s + i.sgstPaise, 0);
      const igstTotalPaise = order.items.reduce((s, i) => s + i.igstPaise, 0);
      const taxTotalPaise = order.items.reduce((s, i) => s + i.taxPaise, 0);

      return client.invoice.create({
        data: {
          invoiceNumber,
          financialYear: fy,
          sequenceNumber: seq,
          sellerId: order.sellerId,
          sellerOrderId: order.id,
          sellerGstin: order.seller.gstin,
          customerName: order.checkoutOrder.customer.fullName,
          billingAddressJson: order.checkoutOrder
            .shippingAddressJson as Prisma.InputJsonValue,
          shippingAddressJson: order.checkoutOrder
            .shippingAddressJson as Prisma.InputJsonValue,
          taxableTotalPaise,
          cgstTotalPaise,
          sgstTotalPaise,
          igstTotalPaise,
          taxTotalPaise,
          grandTotalPaise: order.totalPaise,
          lineItemsSnapshot: order.items as unknown as Prisma.InputJsonValue,
        },
      });
    };

    return tx ? execute(tx) : this.prisma.$transaction(execute);
  }

  /**
   * PRD §9.4: Automatically creates a draft credit note after an approved refund (48h seller review).
   */
  async createDraftCreditNoteForRefund(
    refundId: string,
    tx?: Prisma.TransactionClient,
  ) {
    const execute = async (client: Prisma.TransactionClient) => {
      const existing = await client.creditNote.findUnique({
        where: { refundId },
      });
      if (existing) return existing;

      const refund = await client.refund.findUnique({
        where: { id: refundId },
        include: {
          sellerOrder: { include: { invoice: true, items: true } },
        },
      });
      if (!refund) throw new NotFoundException('Refund not found');

      const invoice =
        refund.sellerOrder.invoice ??
        (await this.issueInvoiceForSellerOrder(refund.sellerOrderId, client));

      const ratio =
        refund.sellerOrder.totalPaise > 0
          ? refund.amountPaise / refund.sellerOrder.totalPaise
          : 1;

      const taxableTotalPaise = Math.round(invoice.taxableTotalPaise * ratio);
      const cgstTotalPaise = Math.round(invoice.cgstTotalPaise * ratio);
      const sgstTotalPaise = Math.round(invoice.sgstTotalPaise * ratio);
      const igstTotalPaise = Math.round(invoice.igstTotalPaise * ratio);
      const taxTotalPaise = cgstTotalPaise + sgstTotalPaise + igstTotalPaise;

      const sellerReviewDeadlineAt = new Date(
        Date.now() +
          VENDORA_CONSTANTS.CREDIT_NOTE_SELLER_REVIEW_HOURS * 60 * 60 * 1000,
      );

      return client.creditNote.create({
        data: {
          financialYear: getIndianFinancialYear(),
          invoiceId: invoice.id,
          refundId: refund.id,
          sellerId: refund.sellerOrder.sellerId,
          status: CreditNoteStatus.DRAFT_PENDING_SELLER,
          taxableTotalPaise,
          cgstTotalPaise,
          sgstTotalPaise,
          igstTotalPaise,
          taxTotalPaise,
          grandTotalPaise: refund.amountPaise,
          lineItemsSnapshot: (refund.itemsJson ??
            invoice.lineItemsSnapshot) as Prisma.InputJsonValue,
          sellerReviewDeadlineAt,
        },
      });
    };

    return tx ? execute(tx) : this.prisma.$transaction(execute);
  }

  async sellerReviewCreditNote(
    userId: string,
    creditNoteId: string,
    approve: boolean,
    rejectionReason?: string,
  ) {
    const seller = await this.prisma.seller.findUnique({ where: { userId } });
    if (!seller) throw new NotFoundException('Seller profile not found');

    const cn = await this.prisma.creditNote.findUnique({
      where: { id: creditNoteId },
    });
    if (!cn) throw new NotFoundException('Credit note not found');
    if (cn.sellerId !== seller.id) {
      throw new ForbiddenException('Credit note does not belong to seller');
    }
    if (
      cn.status !== CreditNoteStatus.DRAFT_PENDING_SELLER &&
      cn.status !== CreditNoteStatus.REVISED_PENDING_SELLER
    ) {
      throw new ConflictException(
        `Credit note cannot be reviewed in status ${cn.status}`,
      );
    }

    if (approve) {
      return this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Seller" WHERE id = ${seller.id}::uuid FOR UPDATE`;
        const last = await tx.creditNote.findFirst({
          where: {
            sellerId: seller.id,
            financialYear: cn.financialYear,
            sequenceNumber: { not: null },
          },
          orderBy: { sequenceNumber: 'desc' },
        });
        const seq = (last?.sequenceNumber ?? 0) + 1;
        const sellerCode = seller.id.slice(0, 6).toUpperCase();
        const creditNoteNumber = `CN-${sellerCode}-${cn.financialYear}-${String(seq).padStart(5, '0')}`;

        return tx.creditNote.update({
          where: { id: cn.id },
          data: {
            status: CreditNoteStatus.APPROVED_ISSUED,
            sequenceNumber: seq,
            creditNoteNumber,
            reviewedBySellerAt: new Date(),
            issuedAt: new Date(),
          },
        });
      });
    }

    if (!rejectionReason?.trim()) {
      throw new BadRequestException(
        'Rejection reason is required when rejecting a draft credit note',
      );
    }

    return this.prisma.creditNote.update({
      where: { id: cn.id },
      data: {
        status: CreditNoteStatus.REJECTED_BY_SELLER,
        sellerRejectionReason: rejectionReason.trim(),
        reviewedBySellerAt: new Date(),
        adminReviewDeadlineAt: new Date(
          Date.now() +
            VENDORA_CONSTANTS.CREDIT_NOTE_ADMIN_REVIEW_HOURS * 60 * 60 * 1000,
        ),
      },
    });
  }

  async adminReviseCreditNote(
    creditNoteId: string,
    adminId: string,
    adminRoles: string[],
    notes: string,
    revisedAmounts?: {
      taxableTotalPaise?: number;
      cgstTotalPaise?: number;
      sgstTotalPaise?: number;
      igstTotalPaise?: number;
      grandTotalPaise?: number;
    },
  ) {
    const cn = await this.prisma.creditNote.findUnique({
      where: { id: creditNoteId },
    });
    if (!cn) throw new NotFoundException('Credit note not found');

    const updated = await this.prisma.creditNote.update({
      where: { id: creditNoteId },
      data: {
        ...revisedAmounts,
        taxTotalPaise:
          revisedAmounts &&
          (revisedAmounts.cgstTotalPaise !== undefined ||
            revisedAmounts.sgstTotalPaise !== undefined ||
            revisedAmounts.igstTotalPaise !== undefined)
            ? (revisedAmounts.cgstTotalPaise ?? cn.cgstTotalPaise) +
              (revisedAmounts.sgstTotalPaise ?? cn.sgstTotalPaise) +
              (revisedAmounts.igstTotalPaise ?? cn.igstTotalPaise)
            : cn.taxTotalPaise,
        status: CreditNoteStatus.REVISED_PENDING_SELLER,
        adminResolutionNotes: notes,
        reviewedByAdminAt: new Date(),
        sellerReviewDeadlineAt: new Date(
          Date.now() +
            VENDORA_CONSTANTS.CREDIT_NOTE_SELLER_REVIEW_HOURS * 60 * 60 * 1000,
        ),
      },
    });

    await this.auditService.log({
      actorId: adminId,
      actorRoles: adminRoles,
      action: 'CREDIT_NOTE_REVISED_BY_ADMIN',
      entityType: 'CreditNote',
      entityId: cn.id,
      afterData: { notes, revisedAmounts },
    });

    return updated;
  }

  async escalateOverdueCreditNotes(now: Date = new Date()): Promise<number> {
    const res = await this.prisma.creditNote.updateMany({
      where: {
        status: {
          in: [
            CreditNoteStatus.DRAFT_PENDING_SELLER,
            CreditNoteStatus.REVISED_PENDING_SELLER,
          ],
        },
        sellerReviewDeadlineAt: { lt: now },
      },
      data: {
        status: CreditNoteStatus.ESCALATED_ADMIN,
        adminReviewDeadlineAt: new Date(
          now.getTime() +
            VENDORA_CONSTANTS.CREDIT_NOTE_ADMIN_REVIEW_HOURS * 60 * 60 * 1000,
        ),
      },
    });
    return res.count;
  }

  async getInvoiceById(
    userId: string,
    roles: string[],
    invoiceId: string,
  ) {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        seller: { select: { id: true, userId: true, businessName: true, gstin: true } },
        sellerOrder: {
          include: { checkoutOrder: { select: { customerId: true, orderNumber: true } } },
        },
      },
    });
    if (!invoice) throw new NotFoundException('Invoice not found');

    const isAdmin = roles.includes('ADMIN') || roles.includes('SUPER_ADMIN');
    const isOwner =
      invoice.seller.userId === userId ||
      invoice.sellerOrder.checkoutOrder.customerId === userId;
    if (!isAdmin && !isOwner) {
      throw new ForbiddenException('Not authorized to view this invoice');
    }
    return invoice;
  }

  async listCreditNotes(userId: string, roles: string[]) {
    if (roles.includes('ADMIN') || roles.includes('SUPER_ADMIN')) {
      return this.prisma.creditNote.findMany({
        include: { invoice: true, refund: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
    }

    const seller = await this.prisma.seller.findUnique({ where: { userId } });
    if (seller) {
      return this.prisma.creditNote.findMany({
        where: { sellerId: seller.id },
        include: { invoice: true, refund: true },
        orderBy: { createdAt: 'desc' },
      });
    }

    return this.prisma.creditNote.findMany({
      where: { refund: { customerId: userId } },
      include: { invoice: true, refund: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async buildGstPdfBuffer(params: {
    title: string;
    financialYear: string;
    rows: Array<{
      type: string;
      number: string;
      date: string;
      taxablePaise: number;
      taxPaise: number;
      grandTotalPaise: number;
    }>;
  }): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 40 });
      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      doc.fontSize(16).text(params.title);
      doc.fontSize(11).text(`Financial Year: ${params.financialYear}`);
      doc.moveDown();

      for (const r of params.rows) {
        doc
          .fontSize(10)
          .text(
            `${r.type} | ${r.number} | ${r.date} | Taxable: INR ${(r.taxablePaise / 100).toFixed(2)} | Tax: INR ${(r.taxPaise / 100).toFixed(2)} | Total: INR ${(r.grandTotalPaise / 100).toFixed(2)}`,
          );
      }

      doc.end();
    });
  }

  private async buildGstExcelBuffer(params: {
    sheetName: string;
    rows: Array<{
      type: string;
      number: string;
      date: string;
      taxablePaise: number;
      cgstPaise: number;
      sgstPaise: number;
      igstPaise: number;
      taxPaise: number;
      grandTotalPaise: number;
    }>;
  }): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet(params.sheetName);
    sheet.columns = [
      { header: 'Type', key: 'type', width: 14 },
      { header: 'Number', key: 'number', width: 24 },
      { header: 'Date', key: 'date', width: 24 },
      { header: 'Taxable (INR)', key: 'taxableInr', width: 16 },
      { header: 'CGST (INR)', key: 'cgstInr', width: 14 },
      { header: 'SGST (INR)', key: 'sgstInr', width: 14 },
      { header: 'IGST (INR)', key: 'igstInr', width: 14 },
      { header: 'Total Tax (INR)', key: 'taxInr', width: 16 },
      { header: 'Grand Total (INR)', key: 'totalInr', width: 18 },
    ];
    for (const r of params.rows) {
      sheet.addRow({
        type: r.type,
        number: r.number,
        date: r.date,
        taxableInr: (r.taxablePaise / 100).toFixed(2),
        cgstInr: (r.cgstPaise / 100).toFixed(2),
        sgstInr: (r.sgstPaise / 100).toFixed(2),
        igstInr: (r.igstPaise / 100).toFixed(2),
        taxInr: (r.taxPaise / 100).toFixed(2),
        totalInr: (r.grandTotalPaise / 100).toFixed(2),
      });
    }
    const arrayBuf = await workbook.xlsx.writeBuffer();
    return Buffer.from(arrayBuf);
  }

  async getSellerGstReport(
    userId: string,
    financialYear?: string,
    format: 'json' | 'csv' | 'pdf' | 'xlsx' = 'json',
  ) {
    const seller = await this.prisma.seller.findUnique({ where: { userId } });
    if (!seller) throw new NotFoundException('Seller profile not found');

    const fy = financialYear ?? getIndianFinancialYear();
    const invoices = await this.prisma.invoice.findMany({
      where: { sellerId: seller.id, financialYear: fy },
      orderBy: { sequenceNumber: 'asc' },
    });
    const creditNotes = await this.prisma.creditNote.findMany({
      where: {
        sellerId: seller.id,
        financialYear: fy,
        status: CreditNoteStatus.APPROVED_ISSUED,
      },
      orderBy: { issuedAt: 'asc' },
    });

    const grossSalesPaise = invoices.reduce((s, i) => s + i.grandTotalPaise, 0);
    const totalGstCollectedPaise = invoices.reduce(
      (s, i) => s + i.taxTotalPaise,
      0,
    );
    const totalCreditNoteGstPaise = creditNotes.reduce(
      (s, c) => s + c.taxTotalPaise,
      0,
    );

    const flatRows = [
      ...invoices.map((i) => ({
        type: 'INVOICE',
        number: i.invoiceNumber,
        date: i.issuedAt.toISOString(),
        taxablePaise: i.taxableTotalPaise,
        cgstPaise: i.cgstTotalPaise,
        sgstPaise: i.sgstTotalPaise,
        igstPaise: i.igstTotalPaise,
        taxPaise: i.taxTotalPaise,
        grandTotalPaise: i.grandTotalPaise,
      })),
      ...creditNotes.map((c) => ({
        type: 'CREDIT_NOTE',
        number: c.creditNoteNumber ?? c.id,
        date: c.issuedAt?.toISOString() ?? '',
        taxablePaise: c.taxableTotalPaise,
        cgstPaise: c.cgstTotalPaise,
        sgstPaise: c.sgstTotalPaise,
        igstPaise: c.igstTotalPaise,
        taxPaise: c.taxTotalPaise,
        grandTotalPaise: c.grandTotalPaise,
      })),
    ];

    if (format === 'csv') {
      const header =
        'Type,Number,Date,TaxablePaise,CGSTPaise,SGSTPaise,IGSTPaise,TotalTaxPaise,GrandTotalPaise';
      const rows = flatRows.map(
        (r) =>
          `${r.type},${r.number},${r.date},${r.taxablePaise},${r.cgstPaise},${r.sgstPaise},${r.igstPaise},${r.taxPaise},${r.grandTotalPaise}`,
      );
      return {
        format: 'csv',
        filename: `gst-report-${seller.id.slice(0, 6)}-${fy}.csv`,
        content: [header, ...rows].join('\n'),
      };
    }

    if (format === 'pdf') {
      const buffer = await this.buildGstPdfBuffer({
        title: `Vendora Seller GST Report - ${seller.businessName}`,
        financialYear: fy,
        rows: flatRows,
      });
      return {
        format: 'pdf',
        filename: `gst-report-${seller.id.slice(0, 6)}-${fy}.pdf`,
        buffer,
      };
    }

    if (format === 'xlsx') {
      const buffer = await this.buildGstExcelBuffer({
        sheetName: `GST-${fy}`,
        rows: flatRows,
      });
      return {
        format: 'xlsx',
        filename: `gst-report-${seller.id.slice(0, 6)}-${fy}.xlsx`,
        buffer,
      };
    }

    return {
      financialYear: fy,
      sellerId: seller.id,
      gstin: seller.gstin,
      invoiceCount: invoices.length,
      creditNoteCount: creditNotes.length,
      grossSalesPaise,
      totalGstCollectedPaise,
      totalCreditNoteGstPaise,
      netGstLiabilityPaise: totalGstCollectedPaise - totalCreditNoteGstPaise,
      invoices,
      creditNotes,
    };
  }

  async getPlatformGstReport(
    financialYear?: string,
    format: 'json' | 'csv' | 'pdf' | 'xlsx' = 'json',
  ) {
    const fy = financialYear ?? getIndianFinancialYear();
    const invoices = await this.prisma.invoice.findMany({
      where: { financialYear: fy },
      include: { seller: { select: { id: true, businessName: true, gstin: true } } },
    });
    const creditNotes = await this.prisma.creditNote.findMany({
      where: {
        financialYear: fy,
        status: CreditNoteStatus.APPROVED_ISSUED,
      },
    });

    const flatRows = [
      ...invoices.map((i) => ({
        type: 'INVOICE',
        number: i.invoiceNumber,
        date: i.issuedAt.toISOString(),
        taxablePaise: i.taxableTotalPaise,
        cgstPaise: i.cgstTotalPaise,
        sgstPaise: i.sgstTotalPaise,
        igstPaise: i.igstTotalPaise,
        taxPaise: i.taxTotalPaise,
        grandTotalPaise: i.grandTotalPaise,
      })),
      ...creditNotes.map((c) => ({
        type: 'CREDIT_NOTE',
        number: c.creditNoteNumber ?? c.id,
        date: c.issuedAt?.toISOString() ?? '',
        taxablePaise: c.taxableTotalPaise,
        cgstPaise: c.cgstTotalPaise,
        sgstPaise: c.sgstTotalPaise,
        igstPaise: c.igstTotalPaise,
        taxPaise: c.taxTotalPaise,
        grandTotalPaise: c.grandTotalPaise,
      })),
    ];

    if (format === 'csv') {
      const header =
        'Type,Number,Date,TaxablePaise,CGSTPaise,SGSTPaise,IGSTPaise,TotalTaxPaise,GrandTotalPaise';
      const rows = flatRows.map(
        (r) =>
          `${r.type},${r.number},${r.date},${r.taxablePaise},${r.cgstPaise},${r.sgstPaise},${r.igstPaise},${r.taxPaise},${r.grandTotalPaise}`,
      );
      return {
        format: 'csv',
        filename: `platform-gst-report-${fy}.csv`,
        content: [header, ...rows].join('\n'),
      };
    }

    if (format === 'pdf') {
      const buffer = await this.buildGstPdfBuffer({
        title: 'Vendora Platform GST Summary Report',
        financialYear: fy,
        rows: flatRows,
      });
      return {
        format: 'pdf',
        filename: `platform-gst-report-${fy}.pdf`,
        buffer,
      };
    }

    if (format === 'xlsx') {
      const buffer = await this.buildGstExcelBuffer({
        sheetName: `Platform-GST-${fy}`,
        rows: flatRows,
      });
      return {
        format: 'xlsx',
        filename: `platform-gst-report-${fy}.xlsx`,
        buffer,
      };
    }

    return {
      financialYear: fy,
      totalInvoices: invoices.length,
      totalCreditNotes: creditNotes.length,
      totalTaxableSalesPaise: invoices.reduce(
        (s, i) => s + i.taxableTotalPaise,
        0,
      ),
      totalGstCollectedPaise: invoices.reduce((s, i) => s + i.taxTotalPaise, 0),
      totalRefundTaxAdjustedPaise: creditNotes.reduce(
        (s, c) => s + c.taxTotalPaise,
        0,
      ),
    };
  }
}
