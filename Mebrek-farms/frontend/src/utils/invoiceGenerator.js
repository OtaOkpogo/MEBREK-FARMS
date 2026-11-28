import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import logo from "../assets/logo.png";

const EGG_CATEGORY_LABELS = {
  big: "Big Eggs",
  jumbo: "Jumbo Eggs",
  turkey: "Turkey Eggs",
  normal: "Normal Eggs",
  small: "Small Eggs",
};

const formatNumber = (value) =>
  Number(value || 0).toLocaleString("en-NG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const formatDate = (value) => {
  if (!value) return "-";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "-";

  return date.toLocaleDateString("en-NG", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
};

const getBase64Image = (img) => {
  const canvas = document.createElement("canvas");

  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;

  const ctx = canvas.getContext("2d");

  if (!ctx) {
    throw new Error("Unable to create logo canvas.");
  }

  ctx.drawImage(img, 0, 0);

  return canvas.toDataURL("image/png");
};

const loadLogo = () =>
  new Promise((resolve) => {
    const img = new Image();

    img.onload = () => {
      try {
        resolve(getBase64Image(img));
      } catch (error) {
        console.error("Could not process Mebrek Farms logo:", error);
        resolve(null);
      }
    };

    img.onerror = () => {
      console.error("Failed to load Mebrek Farms logo.");
      resolve(null);
    };

    img.src = logo;
  });

export const generateInvoice = async (sale) => {
  if (!sale) {
    console.error("Cannot generate invoice: sale information is missing.");
    return;
  }

  try {
    const doc = new jsPDF({
      orientation: "portrait",
      unit: "mm",
      format: "a4",
    });

    /*
     * ============================================================
     * FINANCIAL CALCULATIONS
     * ============================================================
     */

    const lineItems = Array.isArray(sale.lineItems) ? sale.lineItems : [];

    const transport = Number(sale.transportCharge || 0);
    const discount = Number(sale.discount || 0);

    const itemsTotal = lineItems.reduce(
      (sum, item) => sum + Number(item.subtotal || 0),
      0,
    );

    const grandTotal =
      sale.totalAmount !== undefined && sale.totalAmount !== null
        ? Number(sale.totalAmount)
        : Math.max(0, itemsTotal + transport - discount);

    // Actual cash, bank transfer and POS receipts only.
    const payments = Array.isArray(sale.payments)
      ? sale.payments
          .map((payment) => ({
            method: payment.method || "Cash",
            amount: Number(payment.amount || 0),
          }))
          .filter((payment) => payment.amount > 0)
      : [];

    const paymentTotal = payments.reduce(
      (sum, payment) => sum + payment.amount,
      0,
    );

    const cashReceived =
      sale.amountPaid !== undefined && sale.amountPaid !== null
        ? Number(sale.amountPaid)
        : paymentTotal;

    // Previously accumulated customer credit used on this invoice.
    const creditApplied = Number(sale.creditApplied || 0);

    // Outstanding invoice balance.
    const calculatedBalance = Math.max(
      0,
      grandTotal - cashReceived - creditApplied,
    );

    const balance =
      sale.balance !== undefined && sale.balance !== null
        ? Math.max(0, Number(sale.balance))
        : calculatedBalance;

    // Excess cash received becomes credit in the customer's account.
    const newCustomerCredit = Math.max(
      0,
      cashReceived + creditApplied - grandTotal,
    );

    const paymentMethod =
      payments.length === 0
        ? sale.paymentMethod || "Unpaid"
        : payments.length === 1
          ? payments[0].method
          : "Mixed";

    const paymentBreakdown = payments.reduce((result, payment) => {
      result[payment.method] = (result[payment.method] || 0) + payment.amount;

      return result;
    }, {});

    const status =
      sale.status ||
      (grandTotal > 0 && cashReceived + creditApplied >= grandTotal
        ? "Paid"
        : cashReceived + creditApplied > 0
          ? "Part Paid"
          : "Unpaid");

    /*
     * ============================================================
     * LOGO
     * ============================================================
     */

    const logoBase64 = await loadLogo();

    /*
     * ============================================================
     * HEADER
     * ============================================================
     */

    if (logoBase64) {
      doc.addImage(logoBase64, "PNG", 14, 10, 24, 24);
    }

    doc.setFont("helvetica", "bold");
    doc.setFontSize(22);
    doc.setTextColor(22, 101, 52);

    doc.text("MEBREK FARMS", 45, 18);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(80, 80, 80);

    doc.text("Poultry & Agricultural Products", 45, 25);
    doc.text("Egg Sales Invoice", 45, 31);

    doc.setFontSize(9);
    doc.text("Eket, Akwa Ibom, Nigeria", 45, 36);
    doc.text("Tel: +234 903 372 3103", 45, 41);

    doc.setDrawColor(22, 101, 52);
    doc.setLineWidth(0.6);
    doc.line(14, 47, 196, 47);

    /*
     * ============================================================
     * INVOICE INFORMATION
     * ============================================================
     */

    doc.setTextColor(0, 0, 0);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);

    doc.text("SALES INVOICE", 14, 57);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);

    doc.text(`Invoice Number: ${sale.invoiceNumber || "N/A"}`, 14, 65);

    doc.text(`Customer: ${sale.customer || "Walk-in Customer"}`, 14, 72);

    doc.text(`Phone: ${sale.phone || "-"}`, 14, 79);

    doc.text(`Date: ${formatDate(sale.date)}`, 135, 65);

    doc.text(`Payment Method: ${paymentMethod}`, 135, 72);

    /*
     * ============================================================
     * SALES ITEMS
     * ============================================================
     */

    const categoryRows = lineItems.map((item) => {
      const label =
        EGG_CATEGORY_LABELS[item.category] || item.category || "Eggs";

      const crates = Number(item.cratesSold || 0);
      const loose = Number(item.looseEggs || 0);

      const cratePrice = Number(item.cratePrice || 0);
      const eggPrice = Number(item.eggPrice || 0);

      const quantityLabel = [
        crates > 0 ? `${crates} crate${crates === 1 ? "" : "s"}` : null,

        loose > 0 ? `${loose} loose` : null,
      ]
        .filter(Boolean)
        .join(" + ");

      const unitPriceLabel = [
        crates > 0 ? `NGN ${formatNumber(cratePrice)}/crate` : null,

        loose > 0 ? `NGN ${formatNumber(eggPrice)}/egg` : null,
      ]
        .filter(Boolean)
        .join(", ");

      return [
        label,
        quantityLabel || "-",
        unitPriceLabel || "-",
        `NGN ${formatNumber(item.subtotal)}`,
      ];
    });

    autoTable(doc, {
      startY: 87,

      head: [["Item", "Quantity", "Unit Price", "Amount"]],

      body: [
        ...(categoryRows.length > 0
          ? categoryRows
          : [["No item details recorded", "-", "-", "NGN 0.00"]]),

        ...(transport > 0
          ? [["Transport", "-", "-", `NGN ${formatNumber(transport)}`]]
          : []),

        ...(discount > 0
          ? [["Discount", "-", "-", `- NGN ${formatNumber(discount)}`]]
          : []),
      ],

      theme: "grid",

      headStyles: {
        fillColor: [22, 101, 52],
        textColor: 255,
        fontStyle: "bold",
      },

      styles: {
        font: "helvetica",
        fontSize: 9,
        cellPadding: 4,
        overflow: "linebreak",
      },

      columnStyles: {
        0: { cellWidth: 48 },
        1: { cellWidth: 35 },
        2: { cellWidth: 55 },
        3: { cellWidth: 44, halign: "right" },
      },

      margin: {
        left: 14,
        right: 14,
      },
    });

    /*
     * ============================================================
     * FINANCIAL SUMMARY
     * ============================================================
     */

    let y = doc.lastAutoTable.finalY + 12;

    const pageHeight = doc.internal.pageSize.getHeight();

    const ensureSpace = (requiredHeight = 45) => {
      if (y + requiredHeight > pageHeight - 25) {
        doc.addPage();
        y = 20;
      }
    };

    ensureSpace(65);

    doc.setDrawColor(180, 180, 180);
    doc.line(105, y - 5, 196, y - 5);

    const addSummaryRow = (label, amount, options = {}) => {
      const { bold = false, fontSize = 10, prefix = "NGN " } = options;

      doc.setFont("helvetica", bold ? "bold" : "normal");

      doc.setFontSize(fontSize);
      doc.setTextColor(0, 0, 0);

      doc.text(label, 110, y);

      doc.text(`${prefix}${formatNumber(amount)}`, 196, y, { align: "right" });

      y += 7;
    };

    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.setTextColor(22, 101, 52);

    doc.text("FINANCIAL SUMMARY", 110, y);

    y += 9;

    addSummaryRow("Invoice Total", grandTotal, {
      bold: true,
      fontSize: 11,
    });

    addSummaryRow("Cash Received", cashReceived, {
      bold: true,
    });

    if (creditApplied > 0) {
      addSummaryRow("Customer Credit Applied", creditApplied, {
        bold: true,
      });
    }

    doc.setDrawColor(22, 101, 52);
    doc.setLineWidth(0.5);
    doc.line(110, y - 3, 196, y - 3);

    addSummaryRow("Outstanding Balance", balance, {
      bold: true,
      fontSize: 12,
    });

    if (newCustomerCredit > 0) {
      addSummaryRow("New Customer Credit", newCustomerCredit, {
        bold: true,
        fontSize: 11,
      });
    }

    /*
     * ============================================================
     * PAYMENT BREAKDOWN
     * ============================================================
     */

    y += 4;

    ensureSpace(35);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(22, 101, 52);

    doc.text("PAYMENT BREAKDOWN", 14, y);

    y += 7;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(0, 0, 0);

    if (Object.keys(paymentBreakdown).length > 0) {
      Object.entries(paymentBreakdown).forEach(([method, amount]) => {
        ensureSpace(12);

        doc.text(method, 14, y);

        doc.text(`NGN ${formatNumber(amount)}`, 65, y, { align: "right" });

        y += 6;
      });
    } else {
      doc.text("No payment recorded", 14, y);
      y += 6;
    }

    /*
     * ============================================================
     * PAYMENT STATUS
     * ============================================================
     */

    y += 4;

    ensureSpace(25);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(
      status === "Paid" ? 22 : 0,
      status === "Paid" ? 101 : 0,
      status === "Paid" ? 52 : 0,
    );

    doc.text(`PAYMENT STATUS: ${String(status).toUpperCase()}`, 14, y);

    /*
     * ============================================================
     * REMARKS
     * ============================================================
     */

    if (sale.remarks) {
      y += 10;

      ensureSpace(20);

      doc.setFont("helvetica", "bold");
      doc.setFontSize(9);
      doc.setTextColor(0, 0, 0);

      doc.text("Remarks:", 14, y);

      doc.setFont("helvetica", "normal");

      const remarkLines = doc.splitTextToSize(String(sale.remarks), 175);

      doc.text(remarkLines, 14, y + 5);

      y += 5 + remarkLines.length * 5;
    }

    /*
     * ============================================================
     * CUSTOMER CREDIT INFORMATION
     * ============================================================
     */

    if (creditApplied > 0 || newCustomerCredit > 0) {
      y += 8;

      ensureSpace(30);

      doc.setDrawColor(22, 101, 52);
      doc.setLineWidth(0.4);

      doc.line(14, y - 3, 196, y - 3);

      doc.setFont("helvetica", "bold");
      doc.setFontSize(9);
      doc.setTextColor(22, 101, 52);

      doc.text("CUSTOMER CREDIT INFORMATION", 14, y + 3);

      y += 9;

      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(70, 70, 70);

      if (creditApplied > 0) {
        doc.text(
          "Previously accumulated customer credit was applied to this invoice.",
          14,
          y,
        );

        y += 6;
      }

      if (newCustomerCredit > 0) {
        const creditMessage =
          "Excess payment has been credited to the customer's account for a future purchase.";

        const creditLines = doc.splitTextToSize(creditMessage, 175);

        doc.text(creditLines, 14, y);

        y += creditLines.length * 5;
      }
    }

    /*
     * ============================================================
     * FOOTER
     * ============================================================
     */

    ensureSpace(25);

    y += 12;

    doc.setDrawColor(22, 101, 52);
    doc.line(14, y - 5, 196, y - 5);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(22, 101, 52);

    doc.text("Thank you for choosing Mebrek Farms.", 105, y + 3, {
      align: "center",
    });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(100, 100, 100);

    doc.text("Quality Eggs - Trusted Service", 105, y + 9, { align: "center" });

    doc.text("Generated by Mebrek Farm Management System", 105, y + 15, {
      align: "center",
    });

    /*
     * ============================================================
     * SAVE PDF
     * ============================================================
     */

    const safeCustomerName = String(sale.customer || "Customer").replace(
      /[<>:"/\\|?*\x00-\x1F]/g,
      "_",
    );

    const invoiceReference = String(sale.invoiceNumber || "Invoice").replace(
      /[<>:"/\\|?*\x00-\x1F]/g,
      "_",
    );

    doc.save(`Mebrek-Farms-${invoiceReference}-${safeCustomerName}.pdf`);
  } catch (error) {
    console.error("Invoice PDF generation failed:", error);
    alert("Unable to generate invoice PDF. Please try again.");
  }
};
