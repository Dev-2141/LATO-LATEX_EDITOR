import { z } from "zod";
import { PASSWORD_MAX } from "@/lib/security/password";

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, "That email is too long.")
  .pipe(z.email("Enter a valid email address."));

export const displayNameSchema = z
  .string()
  .trim()
  .min(1, "Enter your name.")
  .max(80, "Use at most 80 characters.")
  .refine((v) => !/[<>\u0000-\u001f\u007f]/.test(v), "Remove angle brackets and control characters.");

export const projectNameSchema = z
  .string()
  .trim()
  .min(1, "Give the project a name.")
  .max(120, "Use at most 120 characters.")
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), "Remove control characters.");

export const passwordInput = z.string().min(1, "Enter your password.").max(PASSWORD_MAX);

export const totpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "Enter the 6-digit code from your app.");

export const uuidSchema = z.uuid();
