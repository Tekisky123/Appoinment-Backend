export const validateAppointmentInput = (req, res, next) => {
  // Normalize field names across various client naming conventions
  const applicantName = req.body.applicantName || req.body.fullName;
  const mobileNumber = req.body.mobileNumber || req.body.mobile;
  const reason = req.body.reason || req.body.purpose;
  const issueDetails = req.body.issueDetails || req.body.details || reason;
  const sourceLocation = req.body.sourceLocation || req.body.location || req.body.village || req.body.address;

  const errors = [];

  if (!applicantName || typeof applicantName !== 'string' || applicantName.trim().length < 2) {
    errors.push('Full Name (अर्जदाराचे नाव) is required.');
  }

  // Indian mobile validation (10 digits)
  const cleanMobile = mobileNumber ? String(mobileNumber).trim().replace(/[\s-]/g, '') : '';
  if (!cleanMobile || !/^[6-9]\d{9}$/.test(cleanMobile)) {
    errors.push('A valid 10-digit Indian mobile number (मोबाईल क्रमांक) is required.');
  }

  if (!reason || typeof reason !== 'string' || reason.trim().length < 2) {
    errors.push('Reason / Purpose of Visit (भेटीचा विषय/कारण) is required.');
  }

  if (!issueDetails || typeof issueDetails !== 'string' || issueDetails.trim().length < 2) {
    errors.push('Detailed problem description (समस्येचे सविस्तर वर्णन) is required.');
  }

  if (!sourceLocation || typeof sourceLocation !== 'string' || sourceLocation.trim().length < 2) {
    errors.push('Location (कुठून आला आहात?) is required.');
  }

  if (errors.length > 0) {
    return res.status(400).json({
      success: false,
      message: errors[0],
      errors
    });
  }

  req.body.applicantName = applicantName.trim();
  req.body.mobileNumber = cleanMobile;
  req.body.reason = reason.trim();
  req.body.issueDetails = issueDetails.trim();
  req.body.sourceLocation = sourceLocation.trim();

  next();
};
