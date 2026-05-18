import { prisma } from "../../prisma/client";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { AppError, requireString } from "../../utils/apiResponse";

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

export const signup = async (data: {
  companyName: string;
  email: string;
  password: string;
}) => {
  const companyName = requireString(data.companyName, "companyName", {
    minLength: 2,
    maxLength: 120,
  });
  const email = normalizeEmail(requireString(data.email, "email", { maxLength: 255 }));
  const password = requireString(data.password, "password", { minLength: 8 });

  if (!/\S+@\S+\.\S+/.test(email)) {
    throw new AppError(400, "VALIDATION_ERROR", "email must be valid");
  }

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    throw new AppError(409, "USER_EXISTS", "An account already exists for this email");
  }

  const hashedPassword = await bcrypt.hash(password, 10);

  const org = await prisma.organization.create({
    data: { name: companyName },
  });

  const user = await prisma.user.create({
    data: {
      email,
      password: hashedPassword,
      tenantId: org.id,
    },
  });

  return {
    organization: org,
    user: {
      id: user.id,
      email: user.email,
      tenantId: user.tenantId,
    },
  };
};

export const login = async (data: { email: string; password: string }) => {
  const email = normalizeEmail(requireString(data.email, "email", { maxLength: 255 }));
  const password = requireString(data.password, "password", { minLength: 1 });

  const user = await prisma.user.findUnique({
    where: { email },
  });

  if (!user) throw new AppError(401, "INVALID_CREDENTIALS", "Invalid credentials");

  const isMatch = await bcrypt.compare(password, user.password);
  if (!isMatch) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid credentials");
  }

  const token = jwt.sign(
    {
      userId: user.id,
      tenantId: user.tenantId,
      email: user.email,
    },
    process.env.JWT_SECRET!,
    { expiresIn: "7d" },
  );

  return {
    token,
    user: {
      id: user.id,
      email: user.email,
      tenantId: user.tenantId,
    },
  };
};
