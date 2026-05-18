import { prisma } from "./client";
import { tenantContext } from "../utils/tenantContext";

export const tenantPrisma = {
  candidate: {
    findFirst: async (args: any = {}) => {
      const store = tenantContext.getStore();
      if (!store) throw new Error("No tenant context");

      return prisma.candidate.findFirst({
        ...args,
        where: {
          ...args.where,
          tenantId: store.tenantId,
        },
      });
    },

    findMany: async (args: any = {}) => {
      const store = tenantContext.getStore();
      if (!store) throw new Error("No tenant context");

      return prisma.candidate.findMany({
        ...args,
        where: {
          ...args.where,
          tenantId: store.tenantId,
        },
      });
    },

    count: async (args: any = {}) => {
      const store = tenantContext.getStore();
      if (!store) throw new Error("No tenant context");

      return prisma.candidate.count({
        ...args,
        where: {
          ...args.where,
          tenantId: store.tenantId,
        },
      });
    },

    create: async (args: any) => {
      const store = tenantContext.getStore();
      if (!store) throw new Error("No tenant context");

      return prisma.candidate.create({
        ...args,
        data: {
          ...args.data,
          tenantId: store.tenantId,
        },
      });
    },

    delete: async (args: { where: { id: string } }) => {
      const store = tenantContext.getStore();
      if (!store) throw new Error("No tenant context");

      const existing = await prisma.candidate.findFirst({
        where: {
          ...args.where,
          tenantId: store.tenantId,
        },
      });
      if (!existing) return null;

      return prisma.candidate.delete({
        where: { id: existing.id },
      });
    },
  },
  job: {
    findFirst: async (args: any = {}) => {
      const store = tenantContext.getStore();
      if (!store) throw new Error("No tenant context");

      return prisma.job.findFirst({
        ...args,
        where: {
          ...args.where,
          tenantId: store.tenantId,
        },
      });
    },

    findMany: async (args: any = {}) => {
      const store = tenantContext.getStore();
      if (!store) throw new Error("No tenant context");

      return prisma.job.findMany({
        ...args,
        where: {
          ...args.where,
          tenantId: store.tenantId,
        },
      });
    },

    create: async (args: any) => {
      const store = tenantContext.getStore();
      if (!store) throw new Error("No tenant context");

      return prisma.job.create({
        ...args,
        data: {
          ...args.data,
          tenantId: store.tenantId,
        },
      });
    },

    update: async (args: any) => {
      const store = tenantContext.getStore();
      if (!store) throw new Error("No tenant context");

      const existing = await prisma.job.findFirst({
        where: {
          ...args.where,
          tenantId: store.tenantId,
        },
      });
      if (!existing) return null;

      return prisma.job.update({
        ...args,
        where: { id: existing.id },
      });
    },
  },
  uploadJob: {
    findUnique: async (args: any) => {
      const store = tenantContext.getStore();
      if (!store) throw new Error("No tenant context");

      return prisma.uploadJob.findFirst({
        ...args,
        where: {
          ...args.where,
          tenantId: store.tenantId,
        },
      });
    },
  },
};
