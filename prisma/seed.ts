import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { Language, PrismaClient, RoleName } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { Pool } from 'pg';

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  try {
    const adminEmail = 'admin@vendora.in';
    const passwordHash = await bcrypt.hash('Admin@Vendora123', 10);

    const admin = await prisma.user.upsert({
      where: { email: adminEmail },
      update: {},
      create: {
        email: adminEmail,
        phone: '+919999900001',
        passwordHash,
        fullName: 'Vendora Platform Admin',
        emailVerified: true,
        phoneVerified: true,
        preferredLanguage: Language.EN,
        roles: {
          create: [
            { role: RoleName.CUSTOMER },
            { role: RoleName.ADMIN },
            { role: RoleName.SUPER_ADMIN },
          ],
        },
        notificationPreference: { create: {} },
      },
    });

    const taxSlabs = [
      { name: 'GST 0% Exempt', hsnCode: '0000', gstRateBps: 0 },
      { name: 'GST 5% Essential', hsnCode: '1001', gstRateBps: 500 },
      { name: 'GST 12% Standard Low', hsnCode: '6109', gstRateBps: 1200 },
      { name: 'GST 18% Standard', hsnCode: '8517', gstRateBps: 1800 },
      { name: 'GST 28% Luxury', hsnCode: '8703', gstRateBps: 2800 },
    ];

    for (const slab of taxSlabs) {
      const half = Math.floor(slab.gstRateBps / 2);
      await prisma.taxCategory.upsert({
        where: { name: slab.name },
        update: {},
        create: {
          name: slab.name,
          hsnCode: slab.hsnCode,
          gstRateBps: slab.gstRateBps,
          cgstBps: half,
          sgstBps: slab.gstRateBps - half,
          igstBps: slab.gstRateBps,
        },
      });
    }

    const electronics = await prisma.category.upsert({
      where: { slug: 'electronics' },
      update: {},
      create: {
        name: 'Electronics',
        slug: 'electronics',
        description: 'Electronic devices and accessories',
        commissionRateBps: 800,
      },
    });

    await prisma.category.upsert({
      where: { slug: 'smartphones' },
      update: {},
      create: {
        name: 'Smartphones',
        slug: 'smartphones',
        parentId: electronics.id,
        commissionRateBps: 800,
      },
    });

    const fashion = await prisma.category.upsert({
      where: { slug: 'fashion' },
      update: {},
      create: {
        name: 'Fashion',
        slug: 'fashion',
        description: 'Apparel and footwear',
        commissionRateBps: 1200,
      },
    });

    await prisma.category.upsert({
      where: { slug: 'mens-tshirts' },
      update: {},
      create: {
        name: 'Men T-Shirts',
        slug: 'mens-tshirts',
        parentId: fashion.id,
        commissionRateBps: 1200,
      },
    });

    await prisma.platformSetting.upsert({
      where: { key: 'cod_config' },
      update: {},
      create: {
        key: 'cod_config',
        value: { enabled: true, maxOrderPaise: 1000000 },
        updatedById: admin.id,
      },
    });

    await prisma.platformSetting.upsert({
      where: { key: 'default_commission' },
      update: {},
      create: {
        key: 'default_commission',
        value: { rateBps: 1000 },
        updatedById: admin.id,
      },
    });

    await prisma.platformSetting.upsert({
      where: { key: 'failed_delivery_policy' },
      update: {},
      create: {
        key: 'failed_delivery_policy',
        value: { defaultChargePaise: 5000, borneBy: 'SELLER' },
        updatedById: admin.id,
      },
    });

    console.log('Vendora seed completed successfully');
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
