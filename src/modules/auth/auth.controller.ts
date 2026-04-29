import { Request, Response } from "express";
import * as authService from "./auth.service";
import { handleControllerError, sendSuccess } from "../../utils/apiResponse";

export const signup = async (req: Request, res: Response) => {
  try {
    const { companyName, email, password } = req.body;

    const result = await authService.signup({
      companyName,
      email,
      password,
    });

    return sendSuccess(res, result, "Signup successful", 201);
  } catch (error) {
    console.error("SIGNUP_ERROR", error);
    return handleControllerError(res, error, "SIGNUP_FAILED", "Signup failed");
  }
};
export const login = async (req: Request, res: Response) => {
  try {
    const { email, password } = req.body;

    const result = await authService.login({ email, password });

    return sendSuccess(res, result, "Login successful");
  } catch (error) {
    return handleControllerError(res, error, "LOGIN_FAILED", "Login failed");
  }
};
