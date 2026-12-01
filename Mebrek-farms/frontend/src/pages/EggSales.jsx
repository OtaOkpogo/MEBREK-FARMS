import { useEffect, useMemo, useState } from "react";
import { toast } from "react-toastify";
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip,
  Legend,
  BarChart,
  Bar,
  CartesianGrid,
  XAxis,
  YAxis,
} from "recharts";

import InvoiceModal from "../components/InvoiceModal";
import SaleAccessPanel from "../components/SaleAccessPanel";

import {
  fetchSales,
  fetchSalesSummary,
  fetchOutstandingCustomers,
  createSale,
  updateSale,
  deleteSale,
  restoreSale,
  fetchCustomerSales,
} from "../services/eggSalesService";

import { fetchCustomers, createCustomer } from "../services/customerService";

// =====================================================
// OFFICIAL EGG PRICES
// =====================================================

const EGG_CATEGORY_PRICES = {
  big: 5100,
  jumbo: 5800,
  turkey: 6000,
  normal: 5000,
  small: 4000,
};

const EGG_CATEGORIES = [
  { value: "big", label: "Big" },
  { value: "jumbo", label: "Jumbo" },
  { value: "turkey", label: "Turkey Egg" },
  { value: "normal", label: "Normal" },
  { value: "small", label: "Small" },
];

const PAYMENT_METHODS = ["Cash", "Transfer", "POS"];

const PAYMENT_STATUS_COLORS = {
  Paid: "#22C55E",
  "Part Paid": "#F59E0B",
  Unpaid: "#EF4444",
};

const PAGE_SIZE = 10;

// =====================================================
// HELPERS
// =====================================================

const emptyPayment = () => ({
  method: "Cash",
  amount: "",
});

const emptyLineItem = () => ({
  category: "big",
  cratesSold: "",
  halfCratesSold: "",
  looseEggs: "",
});

const emptyForm = () => ({
  customerId: "",
  customer: "",
  phone: "",
  date: new Date().toISOString().split("T")[0],
  discount: "",
  transportCharge: "",
  amountPaid: "",
  paymentMethod: "Cash",
  remarks: "",
});

const formatCurrency = (value) => `₦${Number(value || 0).toLocaleString()}`;

// Payment history must never be rewritten through the invoice edit form.
const hasSaleFinancialHistory = (sale) =>
  Number(sale?.amountPaid || 0) > 0 ||
  Number(sale?.creditApplied || 0) > 0 ||
  (Array.isArray(sale?.payments) &&
    sale.payments.some((payment) => Number(payment?.amount || 0) > 0));

// Display dates as DD/MM/YYYY while storing/sending dates as YYYY-MM-DD.
const formatDateDMY = (value) => {
  if (!value) return "";

  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[3]}/${match[2]}/${match[1]}`;

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  return `${String(date.getDate()).padStart(2, "0")}/${String(
    date.getMonth() + 1,
  ).padStart(2, "0")}/${date.getFullYear()}`;
};

const parseDateDMY = (value) => {
  const match = String(value || "")
    .trim()
    .match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return "";

  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(year, month - 1, day);

  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return "";
  }

  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};

const formatDate = (value) => formatDateDMY(value) || "-";

// Parse sale dates as local calendar dates to avoid UTC day-boundary shifts.
const getSaleDateLocal = (sale) => {
  const candidates = [sale?.date, sale?.createdAt, sale?.created_at];

  for (const candidate of candidates) {
    if (!candidate) continue;
    const value = String(candidate).trim();
    const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    const dmy = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    let date;

    if (iso) {
      date = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    } else if (dmy) {
      date = new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]));
    } else {
      date = new Date(value);
    }

    if (!Number.isNaN(date.getTime())) return date;
  }

  return null;
};

// Sort sale records by sale date (newest first), supporting ISO and DD/MM/YYYY values.
const getSaleDateTimestamp = (sale) => {
  const candidates = [sale?.date, sale?.createdAt, sale?.created_at];

  for (const candidate of candidates) {
    if (!candidate) continue;
    const value = String(candidate).trim();
    const dmy = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    let date;

    if (dmy) {
      date = new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]));
      if (
        date.getFullYear() !== Number(dmy[3]) ||
        date.getMonth() !== Number(dmy[2]) - 1 ||
        date.getDate() !== Number(dmy[1])
      )
        continue;
    } else {
      const isoDateOnly = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      date = isoDateOnly
        ? new Date(
            Number(isoDateOnly[1]),
            Number(isoDateOnly[2]) - 1,
            Number(isoDateOnly[3]),
          )
        : new Date(value);
    }

    if (!Number.isNaN(date.getTime())) return date.getTime();
  }

  return 0;
};

const getResponseArray = (response, keys = []) => {
  if (Array.isArray(response)) return response;

  if (Array.isArray(response?.data)) return response.data;

  for (const key of keys) {
    if (Array.isArray(response?.[key])) return response[key];

    if (Array.isArray(response?.data?.[key])) {
      return response.data[key];
    }
  }

  return [];
};

const getCustomerFromSale = (sale) => {
  if (sale?.customerId && typeof sale.customerId === "object") {
    return sale.customerId;
  }

  return null;
};

// =====================================================
// COMPONENT
// =====================================================

function FastDatePicker({
  value,
  onChange,
  label = "Pick sale date from calendar",
}) {
  const [open, setOpen] = useState(false);
  const [visibleMonth, setVisibleMonth] = useState(() => {
    const date = value ? new Date(`${value}T12:00:00`) : new Date();
    return new Date(date.getFullYear(), date.getMonth(), 1);
  });

  const selected = value ? new Date(`${value}T12:00:00`) : null;
  const year = visibleMonth.getFullYear();
  const month = visibleMonth.getMonth();
  const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells = Array.from(
    { length: Math.ceil((firstWeekday + daysInMonth) / 7) * 7 },
    (_, index) => {
      const day = index - firstWeekday + 1;
      return day > 0 && day <= daysInMonth ? day : null;
    },
  );

  const chooseDate = (day) => {
    const iso = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    onChange(iso);
    setOpen(false);
  };

  return (
    <div className="relative flex w-11 shrink-0 items-center justify-center">
      <button
        type="button"
        onClick={() => {
          if (!open) {
            const base = value ? new Date(`${value}T12:00:00`) : new Date();
            setVisibleMonth(new Date(base.getFullYear(), base.getMonth(), 1));
          }
          setOpen((previous) => !previous);
        }}
        aria-label={label}
        title={label}
        aria-expanded={open}
        className="flex h-full min-h-[42px] w-full items-center justify-center rounded-lg border border-gray-300 bg-white text-lg hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-green-500"
      >
        <span aria-hidden="true">📅</span>
      </button>
      {open && (
        <div
          className="absolute right-0 top-full z-[100] mt-2 w-64 rounded-xl border border-gray-200 bg-white p-3 shadow-xl"
          role="dialog"
          aria-label="Choose a date"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setVisibleMonth(new Date(year, month - 1, 1))}
              className="rounded-md px-2 py-1 text-lg hover:bg-gray-100"
              aria-label="Previous month"
            >
              ‹
            </button>
            <span className="text-sm font-semibold text-gray-800">
              {visibleMonth.toLocaleDateString("en-GB", {
                month: "long",
                year: "numeric",
              })}
            </span>
            <button
              type="button"
              onClick={() => setVisibleMonth(new Date(year, month + 1, 1))}
              className="rounded-md px-2 py-1 text-lg hover:bg-gray-100"
              aria-label="Next month"
            >
              ›
            </button>
          </div>
          <div className="mb-1 grid grid-cols-7 text-center text-xs font-medium text-gray-500">
            {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((day) => (
              <span key={day} className="py-1">
                {day}
              </span>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {cells.map((day, index) =>
              day ? (
                <button
                  key={day}
                  type="button"
                  onClick={() => chooseDate(day)}
                  className={`h-8 rounded-md text-sm hover:bg-green-100 ${selected && selected.getFullYear() === year && selected.getMonth() === month && selected.getDate() === day ? "bg-green-700 font-semibold text-white hover:bg-green-800" : "text-gray-700"}`}
                  aria-pressed={Boolean(
                    selected &&
                    selected.getFullYear() === year &&
                    selected.getMonth() === month &&
                    selected.getDate() === day,
                  )}
                >
                  {day}
                </button>
              ) : (
                <span key={`blank-${index}`} className="h-8" />
              ),
            )}
          </div>
          <div className="mt-3 flex justify-between border-t pt-2">
            <button
              type="button"
              onClick={() => {
                const today = new Date();
                setVisibleMonth(
                  new Date(today.getFullYear(), today.getMonth(), 1),
                );
                chooseDateForToday();
              }}
              className="text-xs font-medium text-green-700 hover:underline"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-xs text-gray-500 hover:underline"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );

  function chooseDateForToday() {
    const today = new Date();
    onChange(
      `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`,
    );
    setOpen(false);
  }
}

export default function EggSales() {
  // USER
  const [user, setUser] = useState(null);

  // SALES
  const [sales, setSales] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [showDeleted, setShowDeleted] = useState(false);

  // Sales breakdown period: daily, weekly, monthly, or yearly.
  const [salesPeriod, setSalesPeriod] = useState("daily");
  const [salesPeriodDate, setSalesPeriodDate] = useState(() => {
    const today = new Date();
    return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  });
  const [periodSummaryData, setPeriodSummaryData] = useState(null);
  const [periodSummaryLoading, setPeriodSummaryLoading] = useState(false);
  const [periodSummaryError, setPeriodSummaryError] = useState("");
  const [outstandingSearch, setOutstandingSearch] = useState("");
  const [outstandingCustomers, setOutstandingCustomers] = useState([]);
  const [outstandingLoading, setOutstandingLoading] = useState(false);

  // PAGINATION
  const [currentPage, setCurrentPage] = useState(1);

  // SALE FORM
  const [formData, setFormData] = useState(emptyForm());
  const [dateInput, setDateInput] = useState(formatDateDMY(emptyForm().date));
  const [lineItems, setLineItems] = useState([emptyLineItem()]);
  const [payments, setPayments] = useState([emptyPayment()]);
  // Existing customer credit is applied manually to a new invoice.
  const [creditToApply, setCreditToApply] = useState("0");
  const [editingCreditApplied, setEditingCreditApplied] = useState(0);
  const [editingId, setEditingId] = useState(null);
  const [editingHasFinancialHistory, setEditingHasFinancialHistory] =
    useState(false);

  // CUSTOMER
  const [customers, setCustomers] = useState([]);
  const [customerSearch, setCustomerSearch] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const [customerLoading, setCustomerLoading] = useState(false);
  const [showQuickAddCustomer, setShowQuickAddCustomer] = useState(false);
  const [savingCustomer, setSavingCustomer] = useState(false);

  const [newCustomer, setNewCustomer] = useState({
    name: "",
    phone: "",
    email: "",
    address: "",
    customerType: "Individual",
    notes: "",
  });

  // CUSTOMER HISTORY
  const [customerHistory, setCustomerHistory] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  // INVOICE
  const [selectedSale, setSelectedSale] = useState(null);
  const [showInvoice, setShowInvoice] = useState(false);

  // ===================================================
  // LOAD USER
  // ===================================================

  useEffect(() => {
    try {
      const storedUser = localStorage.getItem("user");
      const storedRole = localStorage.getItem("role");

      if (storedUser) {
        const parsedUser = JSON.parse(storedUser);
        setUser({
          ...parsedUser,
          role:
            storedRole ||
            parsedUser?.role ||
            parsedUser?.user?.role ||
            parsedUser?.admin?.role ||
            "",
        });
      } else {
        setUser({ role: storedRole || "" });
      }
    } catch {
      setUser({
        role: localStorage.getItem("role") || "",
      });
    }
  }, []);

  const normalizedRole = String(user?.role || "")
    .trim()
    .toLowerCase();
  const isSuperadmin = normalizedRole === "superadmin";
  const isManager = normalizedRole === "manager";
  const canManageSales = isSuperadmin || isManager;
  const canChangeSaleCustomer = !editingId || !editingHasFinancialHistory;
  // Managers and superadmins may correct invoice details and original payment
  // segments. Staff must use Add Payment for additional receipts.
  const canEditSaleDetails =
    !editingId || !editingHasFinancialHistory || canManageSales;
  const canEditPaymentSegments =
    !editingId || !editingHasFinancialHistory || canManageSales;

  useEffect(() => {
    if (user?.role === "superadmin" || user?.role === "manager") {
      loadOutstandingCustomers();
    }
  }, [user?.role]);

  // ===================================================
  // LOAD ALL-TIME OUTSTANDING CUSTOMER SUMMARIES
  // ===================================================

  const loadOutstandingCustomers = async () => {
    if (!["superadmin", "manager"].includes(user?.role)) return;
    try {
      setOutstandingLoading(true);
      const response = await fetchOutstandingCustomers();
      const rows = Array.isArray(response)
        ? response
        : Array.isArray(response?.customers)
          ? response.customers
          : [];
      setOutstandingCustomers(rows);
    } catch (error) {
      console.error("LOAD OUTSTANDING EGG CUSTOMERS ERROR:", error);
      toast.error(
        error?.response?.data?.message ||
          "Unable to load outstanding customer balances.",
      );
    } finally {
      setOutstandingLoading(false);
    }
  };

  // ===================================================
  // LOAD SALES
  // ===================================================

  const loadSales = async () => {
    try {
      setLoading(true);

      const response = await fetchSales();
      const data = getResponseArray(response, ["sales"]);

      setSales(data);
    } catch (error) {
      console.error("LOAD EGG SALES ERROR:", error);

      toast.error(
        error?.response?.data?.message ||
          error?.message ||
          "Unable to load egg sales.",
      );
    } finally {
      setLoading(false);
    }
  };

  // ===================================================
  // LOAD SERVER-SIDE PERIOD SALES SUMMARY
  // ===================================================

  useEffect(() => {
    if (user?.role !== "superadmin") {
      setPeriodSummaryData(null);
      setPeriodSummaryError("");
      setPeriodSummaryLoading(false);
      return undefined;
    }

    let cancelled = false;
    const loadSummary = async () => {
      try {
        setPeriodSummaryLoading(true);
        setPeriodSummaryError("");
        setPeriodSummaryData(null);
        const response = await fetchSalesSummary({
          period: salesPeriod,
          date: salesPeriodDate,
        });
        if (!cancelled) setPeriodSummaryData(response);
      } catch (error) {
        if (!cancelled) {
          setPeriodSummaryError(
            error?.response?.data?.message ||
              error?.message ||
              "Unable to load the sales breakdown.",
          );
          setPeriodSummaryData(null);
        }
      } finally {
        if (!cancelled) setPeriodSummaryLoading(false);
      }
    };

    loadSummary();
    return () => {
      cancelled = true;
    };
  }, [user?.role, salesPeriod, salesPeriodDate]);

  // ===================================================
  // LOAD CUSTOMERS
  // ===================================================

  const loadCustomers = async () => {
    try {
      setCustomerLoading(true);

      const response = await fetchCustomers();
      const data = getResponseArray(response, ["customers"]);

      setCustomers(data);
    } catch (error) {
      console.error("LOAD CUSTOMERS ERROR:", error);

      toast.error(
        error?.response?.data?.message || "Unable to load customers.",
      );
    } finally {
      setCustomerLoading(false);
    }
  };

  useEffect(() => {
    loadSales();
    loadCustomers();
  }, []);

  // ===================================================
  // FORM CHANGE
  // ===================================================

  const handleChange = (event) => {
    const { name, value } = event.target;

    if (name === "date") {
      setDateInput(value);
      setFormData((previous) => ({
        ...previous,
        date: parseDateDMY(value),
      }));
      return;
    }

    setFormData((previous) => ({
      ...previous,
      [name]: value,
    }));
  };

  const handleCalendarDateChange = (value) => {
    if (!value) return;
    setDateInput(formatDateDMY(value));
    setFormData((previous) => ({ ...previous, date: value }));
  };

  // ===================================================
  // CUSTOMER SEARCH
  // ===================================================

  const filteredCustomers = useMemo(() => {
    const query = customerSearch.trim().toLowerCase();

    if (!query) return customers.slice(0, 10);

    return customers
      .filter((customer) => {
        const name = String(customer?.name || "").toLowerCase();
        const phone = String(customer?.phone || "").toLowerCase();
        const email = String(customer?.email || "").toLowerCase();

        return (
          name.includes(query) || phone.includes(query) || email.includes(query)
        );
      })
      .slice(0, 10);
  }, [customers, customerSearch]);

  // ===================================================
  // SELECT CUSTOMER
  // ===================================================

  const selectCustomer = async (customer) => {
    if (!customer) return;

    setCreditToApply("0");
    setCustomerHistory(null);
    setSelectedCustomer(customer);

    setFormData((previous) => ({
      ...previous,
      customerId: customer._id || customer.id || "",
      customer: customer.name || "",
      phone: customer.phone || "",
    }));

    setCustomerSearch(customer.name || "");
    setShowCustomerDropdown(false);

    await loadCustomerHistory(customer._id || customer.id);
  };

  // ===================================================
  // CLEAR CUSTOMER
  // ===================================================

  const clearSelectedCustomer = () => {
    setSelectedCustomer(null);
    setCustomerSearch("");
    setCustomerHistory(null);
    setCreditToApply("0");

    setFormData((previous) => ({
      ...previous,
      customerId: "",
      customer: "",
      phone: "",
    }));
  };

  // ===================================================
  // CUSTOMER HISTORY
  // ===================================================

  const loadCustomerHistory = async (customerId) => {
    if (!customerId) {
      setCustomerHistory(null);
      return;
    }

    try {
      setHistoryLoading(true);

      const response = await fetchCustomerSales(customerId);

      setCustomerHistory(response?.data || response || null);
    } catch (error) {
      console.error("CUSTOMER HISTORY ERROR:", error);
      setCustomerHistory(null);
    } finally {
      setHistoryLoading(false);
    }
  };

  // ===================================================
  // QUICK ADD CUSTOMER
  // ===================================================

  const handleNewCustomerChange = (event) => {
    const { name, value } = event.target;

    setNewCustomer((previous) => ({
      ...previous,
      [name]: value,
    }));
  };

  const handleCreateCustomer = async (event) => {
    event.preventDefault();

    const name = newCustomer.name.trim();

    if (!name) {
      toast.error("Customer name is required.");
      return;
    }

    try {
      setSavingCustomer(true);

      const response = await createCustomer({
        name,
        phone: newCustomer.phone.trim(),
        email: newCustomer.email.trim(),
        address: newCustomer.address.trim(),
        customerType: newCustomer.customerType,
        notes: newCustomer.notes.trim(),
      });

      const createdCustomer =
        response?.customer ||
        response?.data?.customer ||
        response?.data ||
        response;

      if (!createdCustomer) {
        throw new Error(
          "Customer was created but no customer record was returned.",
        );
      }

      setCustomers((previous) => [
        createdCustomer,
        ...previous.filter(
          (item) => String(item?._id) !== String(createdCustomer?._id),
        ),
      ]);

      await selectCustomer(createdCustomer);

      setNewCustomer({
        name: "",
        phone: "",
        email: "",
        address: "",
        customerType: "Individual",
        notes: "",
      });

      setShowQuickAddCustomer(false);

      toast.success("Customer created successfully.");
    } catch (error) {
      console.error("CREATE CUSTOMER ERROR:", error);

      toast.error(
        error?.response?.data?.message ||
          error?.message ||
          "Unable to create customer.",
      );
    } finally {
      setSavingCustomer(false);
    }
  };

  // ===================================================
  // LINE ITEMS
  // ===================================================

  const addLineItem = () => {
    const usedCategories = new Set(lineItems.map((item) => item.category));

    const nextCategory = EGG_CATEGORIES.find(
      (category) => !usedCategories.has(category.value),
    )?.value;

    if (!nextCategory) {
      toast.info("All egg categories have already been added.");
      return;
    }

    setLineItems((previous) => [
      ...previous,
      {
        category: nextCategory,
        cratesSold: "",
        halfCratesSold: "",
        looseEggs: "",
      },
    ]);
  };

  const removeLineItem = (index) => {
    setLineItems((previous) => {
      if (previous.length === 1) return previous;

      return previous.filter((_, itemIndex) => itemIndex !== index);
    });
  };

  const updateLineItem = (index, field, value) => {
    setLineItems((previous) =>
      previous.map((item, itemIndex) =>
        itemIndex === index ? { ...item, [field]: value } : item,
      ),
    );
  };

  // ===================================================
  // LINE ITEM CALCULATIONS
  // ===================================================

  const lineItemsWithSubtotal = useMemo(() => {
    return lineItems.map((item) => {
      const cratePrice = EGG_CATEGORY_PRICES[item.category] || 0;
      const eggPrice = Math.round(cratePrice / 30);
      const cratesSold = Number(item.cratesSold || 0);
      const halfCratesSold = Number(item.halfCratesSold || 0);
      const looseEggs = Number(item.looseEggs || 0);
      const halfCratePrice = cratePrice / 2;
      const subtotal =
        cratesSold * cratePrice +
        halfCratesSold * halfCratePrice +
        looseEggs * eggPrice;

      return {
        ...item,
        cratePrice,
        halfCratePrice,
        eggPrice,
        subtotal,
      };
    });
  }, [lineItems]);

  const itemsTotal = useMemo(
    () =>
      lineItemsWithSubtotal.reduce(
        (sum, item) => sum + Number(item.subtotal || 0),
        0,
      ),
    [lineItemsWithSubtotal],
  );

  const grandTotal = useMemo(() => {
    const transportCharge = Number(formData.transportCharge || 0);
    const discount = Number(formData.discount || 0);

    return Math.max(0, itemsTotal + transportCharge - discount);
  }, [itemsTotal, formData.transportCharge, formData.discount]);

  // ===================================================
  // PAYMENT SEGMENTS
  // ===================================================

  const handlePaymentChange = (index, field, value) => {
    setPayments((previous) =>
      previous.map((payment, paymentIndex) =>
        paymentIndex === index ? { ...payment, [field]: value } : payment,
      ),
    );
  };

  const addPaymentRow = () => {
    setPayments((previous) => [...previous, emptyPayment()]);
  };

  const removePaymentRow = (index) => {
    setPayments((previous) => {
      if (previous.length === 1) return [emptyPayment()];

      return previous.filter((_, paymentIndex) => paymentIndex !== index);
    });
  };

  const normalizedPayments = useMemo(
    () =>
      payments
        .map((payment) => ({
          method: payment.method || "Cash",
          amount: Number(payment.amount || 0),
        }))
        .filter((payment) => payment.amount > 0),
    [payments],
  );

  const totalPayments = useMemo(
    () => normalizedPayments.reduce((sum, payment) => sum + payment.amount, 0),
    [normalizedPayments],
  );

  const paymentBreakdown = useMemo(
    () =>
      PAYMENT_METHODS.map((method) => ({
        method,
        amount: normalizedPayments
          .filter((payment) => payment.method === method)
          .reduce((sum, payment) => sum + payment.amount, 0),
      })),
    [normalizedPayments],
  );

  // The selected customer's balance comes from the server-side credit account.
  // Cash received and customer credit remain separate amounts.
  const availableCustomerCredit = Number(
    customerHistory?.summary?.availableCredit || 0,
  );
  const requestedCreditToApply = Number(creditToApply || 0);
  const maximumCreditToApply = Math.min(
    availableCustomerCredit,
    Math.max(0, grandTotal - totalPayments),
  );
  const creditInputInvalid =
    !Number.isFinite(requestedCreditToApply) ||
    requestedCreditToApply < 0 ||
    requestedCreditToApply > maximumCreditToApply;
  const creditAppliedForPreview = editingId
    ? Math.min(Number(editingCreditApplied || 0), grandTotal)
    : requestedCreditToApply;
  const creditToRestorePreview = editingId
    ? Math.max(0, Number(editingCreditApplied || 0) - creditAppliedForPreview)
    : 0;
  const overpaymentCredit = editingId
    ? 0
    : Math.max(0, totalPayments - grandTotal);
  const balance = Math.max(
    0,
    grandTotal - totalPayments - creditAppliedForPreview,
  );
  const settledAmount = totalPayments + creditAppliedForPreview;
  const historicalOverpaymentPreview =
    editingId && editingHasFinancialHistory
      ? Math.max(0, settledAmount - grandTotal)
      : 0;
  const paymentStatus =
    grandTotal > 0 && settledAmount >= grandTotal
      ? "Paid"
      : settledAmount > 0
        ? "Part Paid"
        : "Unpaid";
  const canSubmitSale = editingId
    ? editingHasFinancialHistory
      ? true
      : totalPayments <= grandTotal
    : !creditInputInvalid && !(overpaymentCredit > 0 && !formData.customerId);

  // ===================================================
  // START EDIT
  // ===================================================

  const startEdit = async (sale) => {
    if (!canManageSales) {
      toast.error("Only managers and superadmins can edit sales records.");
      return;
    }

    if (sale?.isVoided) {
      toast.error("A voided invoice cannot be edited.");
      return;
    }

    if (sale?.isDeleted) {
      toast.error("Restore this invoice before editing it.");
      return;
    }

    const hasFinancialHistory = hasSaleFinancialHistory(sale);

    setEditingId(sale._id);
    setEditingHasFinancialHistory(hasFinancialHistory);
    setCreditToApply("0");
    setEditingCreditApplied(Number(sale.creditApplied || 0));

    const customerRecord = getCustomerFromSale(sale);

    setSelectedCustomer(customerRecord);
    setCustomerSearch(customerRecord?.name || sale.customer || "");

    setFormData({
      customerId:
        sale.customerId && typeof sale.customerId === "object"
          ? sale.customerId._id || ""
          : sale.customerId || "",
      customer: sale.customer || customerRecord?.name || "",
      phone: sale.phone || customerRecord?.phone || "",
      date: sale.date
        ? String(sale.date).slice(0, 10)
        : new Date().toISOString().split("T")[0],
      discount: sale.discount ?? "",
      transportCharge: sale.transportCharge ?? "",
      amountPaid: sale.amountPaid ?? "",
      paymentMethod: sale.paymentMethod || "Cash",
      remarks: sale.remarks || "",
    });
    setDateInput(
      formatDateDMY(sale.date || new Date().toISOString().split("T")[0]),
    );

    if (Array.isArray(sale.lineItems) && sale.lineItems.length > 0) {
      setLineItems(
        sale.lineItems.map((item) => ({
          category: item.category || "big",
          cratesSold: item.cratesSold ?? "",
          halfCratesSold: item.halfCratesSold ?? "",
          looseEggs: item.looseEggs ?? "",
        })),
      );
    } else {
      setLineItems([
        {
          category: "big",
          cratesSold: sale.cratesSold ?? "",
          halfCratesSold: sale.halfCratesSold ?? "",
          looseEggs: sale.looseEggs ?? "",
        },
      ]);
    }

    if (Array.isArray(sale.payments) && sale.payments.length > 0) {
      setPayments(
        sale.payments.map((payment) => ({
          method: PAYMENT_METHODS.includes(payment.method)
            ? payment.method
            : "Cash",
          amount: payment.amount ?? "",
        })),
      );
    } else if (Number(sale.amountPaid || 0) > 0) {
      const legacyMethod = PAYMENT_METHODS.includes(sale.paymentMethod)
        ? sale.paymentMethod
        : "Cash";

      setPayments([
        {
          method: legacyMethod,
          amount: sale.amountPaid,
        },
      ]);
    } else {
      setPayments([emptyPayment()]);
    }

    if (sale.customerId && typeof sale.customerId === "object") {
      await loadCustomerHistory(sale.customerId._id);
    } else if (sale.customerId) {
      await loadCustomerHistory(sale.customerId);
    } else {
      setCustomerHistory(null);
    }

    window.scrollTo({
      top: 0,
      behavior: "smooth",
    });
  };

  // ===================================================
  // CANCEL EDIT
  // ===================================================

  const cancelEdit = () => {
    setEditingId(null);
    setEditingHasFinancialHistory(false);
    setCreditToApply("0");
    setEditingCreditApplied(0);
    const resetForm = emptyForm();
    setFormData(resetForm);
    setDateInput(formatDateDMY(resetForm.date));
    setLineItems([emptyLineItem()]);
    setPayments([emptyPayment()]);
    setSelectedCustomer(null);
    setCustomerSearch("");
    setCustomerHistory(null);
  };

  // ===================================================
  // SUBMIT SALE
  // ===================================================

  const handleSubmit = async (event) => {
    event.preventDefault();

    if (!formData.customer.trim()) {
      toast.error("Please select or enter a customer.");
      return;
    }

    const parsedSaleDate = parseDateDMY(dateInput);
    if (!parsedSaleDate) {
      toast.error(
        "Enter a valid sale date in DD/MM/YYYY format, for example 05/10/2026.",
      );
      return;
    }

    if (!lineItems.length) {
      toast.error("Add at least one egg category.");
      return;
    }

    for (const item of lineItems) {
      const crates = Number(item.cratesSold || 0);
      const halfCrates = Number(item.halfCratesSold || 0);
      const loose = Number(item.looseEggs || 0);

      if (
        !Number.isFinite(crates) ||
        !Number.isFinite(halfCrates) ||
        !Number.isFinite(loose) ||
        crates < 0 ||
        halfCrates < 0 ||
        loose < 0
      ) {
        toast.error("Egg quantities must be valid non-negative numbers.");
        return;
      }

      if (crates === 0 && halfCrates === 0 && loose === 0) {
        toast.error(
          "Each selected egg category must contain at least one full crate, half crate, or loose egg.",
        );
        return;
      }
    }

    const categorySet = new Set();

    for (const item of lineItems) {
      if (categorySet.has(item.category)) {
        toast.error(
          `The ${item.category} egg category has been added more than once.`,
        );
        return;
      }

      categorySet.add(item.category);
    }

    // For invoices without financial history, do not save an amount paid above
    // the invoice total through the edit form. Historical invoices are different:
    // the backend reconciles any resulting credit without rewriting payments.
    if (
      editingId &&
      !editingHasFinancialHistory &&
      totalPayments > grandTotal
    ) {
      toast.error(
        "The payment total cannot exceed the invoice total. Record additional receipts through Add Payment.",
      );
      return;
    }

    if (!editingId && creditInputInvalid) {
      toast.error(
        `Applied customer credit cannot exceed the available credit or the invoice balance after cash payments (${formatCurrency(maximumCreditToApply)}).`,
      );
      return;
    }

    if (!editingId && overpaymentCredit > 0 && !formData.customerId) {
      toast.error(
        "Select a registered customer before recording an overpayment, so the excess can be saved as customer credit.",
      );
      return;
    }

    try {
      setSaving(true);

      const payload = {
        date: parsedSaleDate,
        remarks: formData.remarks || "",
      };

      // A customer with existing financial history cannot be replaced.
      if (canChangeSaleCustomer) {
        payload.customerId = formData.customerId || undefined;
        payload.customer = formData.customer.trim();
        payload.phone = formData.phone.trim();
      }

      // Managers and superadmins may correct invoice quantities and charges,
      // including on invoices with financial history.
      if (canEditSaleDetails) {
        payload.lineItems = lineItems.map((item) => ({
          category: item.category,
          cratesSold: Number(item.cratesSold || 0),
          halfCratesSold: Number(item.halfCratesSold || 0),
          looseEggs: Number(item.looseEggs || 0),
        }));
        payload.discount = Number(formData.discount || 0);
        payload.transportCharge = Number(formData.transportCharge || 0);
      }

      // Managers and superadmins can correct original payment segments.
      // Staff cannot rewrite historical receipts and must use Add Payment.
      if (canEditPaymentSegments) {
        payload.payments = normalizedPayments;
        payload.amountPaid = totalPayments;
      }

      // Customer credit is applied only when a new invoice is created.
      if (!editingId) {
        payload.creditToApply = requestedCreditToApply;
      }

      if (editingId) {
        await updateSale(editingId, payload);
        toast.success("Egg sale updated successfully.");
      } else {
        await createSale(payload);
        toast.success("Egg sale recorded successfully.");
      }

      const customerId = formData.customerId;

      cancelEdit();
      await loadSales();
      await loadOutstandingCustomers();

      if (customerId) {
        await loadCustomerHistory(customerId);
      }
    } catch (error) {
      console.error("SAVE EGG SALE ERROR:", error);

      toast.error(
        error?.response?.data?.message ||
          error?.message ||
          "Unable to save egg sale.",
      );
    } finally {
      setSaving(false);
    }
  };

  // ===================================================
  // =====================================================
  // SOFT DELETE (INVOICES WITHOUT FINANCIAL HISTORY)
  // =====================================================

  const handleDelete = async (sale) => {
    if (!isSuperadmin) {
      toast.error("Only a superadmin can delete egg-sale invoices.");
      return;
    }

    if (hasSaleFinancialHistory(sale)) {
      toast.error("This invoice has financial history. Use Void instead.");
      return;
    }

    const reason = window
      .prompt(
        `Enter the reason for deleting invoice ${sale.invoiceNumber || ""}:`,
        "",
      )
      ?.trim();

    if (!reason) {
      toast.info("Deletion cancelled. A reason is required.");
      return;
    }

    if (reason.length > 1000) {
      toast.error("The deletion reason cannot exceed 1,000 characters.");
      return;
    }

    const confirmed = window.confirm(
      `Confirm deletion of invoice ${sale.invoiceNumber || ""}? This will move it to deleted records, where a superadmin can restore it.`,
    );

    if (!confirmed) return;

    try {
      await deleteSale(sale._id, { reason });

      toast.success("Invoice deleted successfully.");

      await loadSales();
      await loadOutstandingCustomers();
    } catch (error) {
      console.error("DELETE EGG SALE ERROR:", error);

      toast.error(
        error?.response?.data?.message ||
          error?.message ||
          "Unable to delete sale.",
      );
    }
  };

  // =====================================================
  // FINANCIAL VOID (SUPERADMIN ONLY)
  // =====================================================

  const handleVoid = async (sale) => {
    if (!isSuperadmin) {
      toast.error("Only a superadmin can void an invoice.");
      return;
    }

    if (sale?.isVoided) {
      toast.info("This invoice has already been voided.");
      return;
    }

    const reason = window
      .prompt(
        `Enter the reason for voiding invoice ${sale.invoiceNumber || ""}. This action preserves the invoice and payment history.`,
        "",
      )
      ?.trim();

    if (!reason) {
      toast.info("Invoice void cancelled. A reason is required.");
      return;
    }

    if (reason.length > 1000) {
      toast.error("The void reason cannot exceed 1,000 characters.");
      return;
    }

    const confirmed = window.confirm(
      `Confirm voiding invoice ${sale.invoiceNumber || ""}? Financial adjustments will be made to the customer's credit account. This action cannot be undone.`,
    );

    if (!confirmed) return;

    try {
      // The DELETE endpoint handles soft deletion for unpaid invoices and
      // financial voiding when a reason is supplied for a paid/part-paid invoice.
      await deleteSale(sale._id, { reason });

      toast.success("Invoice voided and financial reconciliation completed.");
      await loadSales();
      await loadOutstandingCustomers();

      const customerId =
        typeof sale.customerId === "object"
          ? sale.customerId?._id
          : sale.customerId;

      if (customerId) {
        await loadCustomerHistory(customerId);
      }
    } catch (error) {
      console.error("VOID EGG SALE ERROR:", error);

      toast.error(
        error?.response?.data?.message ||
          error?.message ||
          "Unable to void invoice.",
      );
    }
  };

  // =====================================================
  // RESTORE
  // =====================================================

  const handleRestore = async (sale) => {
    if (sale?.isVoided) {
      toast.error("A voided invoice cannot be restored as a deleted invoice.");
      return;
    }

    const confirmed = window.confirm(
      `Restore invoice ${sale.invoiceNumber || ""}?`,
    );

    if (!confirmed) return;

    try {
      await restoreSale(sale._id);

      toast.success("Egg sale restored successfully.");
      await loadSales();
      await loadOutstandingCustomers();
    } catch (error) {
      console.error("RESTORE EGG SALE ERROR:", error);

      toast.error(
        error?.response?.data?.message ||
          error?.message ||
          "Unable to restore sale.",
      );
    }
  };

  // ===================================================
  // INVOICE
  // ===================================================

  const handleInvoice = (sale) => {
    setSelectedSale(sale);
    setShowInvoice(true);
  };

  // ===================================================
  // FILTER SALES
  // ===================================================

  const filteredSales = useMemo(() => {
    const query = search.trim().toLowerCase();

    return sales
      .filter((sale) => {
        if (!showDeleted && sale.isDeleted) return false;
        if (showDeleted && !sale.isDeleted) return false;

        if (statusFilter === "Voided") {
          if (!sale.isVoided) return false;
        } else {
          if (sale.isVoided) return false;
          if (statusFilter !== "All" && sale.status !== statusFilter) {
            return false;
          }
        }

        if (!query) return true;

        const invoice = String(sale.invoiceNumber || "").toLowerCase();
        const customer = String(sale.customer || "").toLowerCase();
        const phone = String(sale.phone || "").toLowerCase();

        return (
          invoice.includes(query) ||
          customer.includes(query) ||
          phone.includes(query)
        );
      })
      .sort((a, b) => getSaleDateTimestamp(b) - getSaleDateTimestamp(a));
  }, [sales, search, statusFilter, showDeleted]);

  // ===================================================
  // PAGINATION
  // ===================================================

  useEffect(() => {
    setCurrentPage(1);
  }, [search, statusFilter, showDeleted]);

  const totalPages = Math.max(1, Math.ceil(filteredSales.length / PAGE_SIZE));

  const paginatedSales = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;

    return filteredSales.slice(start, start + PAGE_SIZE);
  }, [filteredSales, currentPage]);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  // ===================================================
  // KPI DATA
  // ===================================================

  const activeSales = sales.filter((sale) => !sale.isDeleted && !sale.isVoided);

  const totalRevenue = activeSales.reduce(
    (sum, sale) => sum + Number(sale.totalAmount || 0),
    0,
  );

  const amountReceived = activeSales.reduce(
    (sum, sale) => sum + Number(sale.amountPaid || 0),
    0,
  );

  const outstandingBalance = activeSales.reduce(
    (sum, sale) => sum + Number(sale.balance || 0),
    0,
  );

  const totalTransactions = activeSales.length;

  const paidCount = activeSales.filter((sale) => sale.status === "Paid").length;

  const partPaidCount = activeSales.filter(
    (sale) => sale.status === "Part Paid",
  ).length;

  const unpaidCount = activeSales.filter(
    (sale) => sale.status === "Unpaid",
  ).length;

  // Outstanding balances come from the all-time, role-protected backend summary.

  const filteredOutstandingCustomers = useMemo(() => {
    const query = outstandingSearch.trim().toLowerCase();
    if (!query) return outstandingCustomers;

    return outstandingCustomers.filter((customer) =>
      [customer.name, customer.phone].some((value) =>
        String(value || "")
          .toLowerCase()
          .includes(query),
      ),
    );
  }, [outstandingCustomers, outstandingSearch]);

  const totalOutstandingCustomers = outstandingCustomers.length;

  const viewOutstandingCustomerSales = (customer) => {
    setShowDeleted(false);
    setStatusFilter("All");
    setSearch(
      customer.name === "Unknown customer" ? customer.phone : customer.name,
    );
    window.setTimeout(() => {
      document.getElementById("egg-sales-records")?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }, 0);
  };

  // ===================================================
  // PAYMENT STATUS CHART
  // ===================================================

  const paymentStatusData = [
    {
      name: "Paid",
      value: paidCount,
      color: PAYMENT_STATUS_COLORS.Paid,
    },
    {
      name: "Part Paid",
      value: partPaidCount,
      color: PAYMENT_STATUS_COLORS["Part Paid"],
    },
    {
      name: "Unpaid",
      value: unpaidCount,
      color: PAYMENT_STATUS_COLORS.Unpaid,
    },
  ];

  const paymentStatusTotal = paidCount + partPaidCount + unpaidCount;

  // ===================================================
  // REVENUE CHART
  // ===================================================

  const revenueChartData = useMemo(() => {
    const grouped = {};

    activeSales.forEach((sale) => {
      const date = new Date(sale.date || sale.createdAt);

      if (Number.isNaN(date.getTime())) return;

      const key = date.toISOString().split("T")[0];

      if (!grouped[key]) {
        grouped[key] = {
          date: key,
          revenue: 0,
          paid: 0,
        };
      }

      grouped[key].revenue += Number(sale.totalAmount || 0);
      grouped[key].paid += Number(sale.amountPaid || 0);
    });

    return Object.values(grouped)
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-14)
      .map((item) => ({
        ...item,
        label: new Date(`${item.date}T12:00:00`).toLocaleDateString("en-NG", {
          month: "short",
          day: "numeric",
        }),
      }));
  }, [activeSales]);

  // ===================================================
  // CATEGORY TOTALS
  // ===================================================

  const categoryTotals = useMemo(() => {
    const totals = {
      big: 0,
      jumbo: 0,
      turkey: 0,
      normal: 0,
      small: 0,
    };

    activeSales.forEach((sale) => {
      if (Array.isArray(sale.lineItems)) {
        sale.lineItems.forEach((item) => {
          if (totals[item.category] !== undefined) {
            totals[item.category] +=
              Number(item.cratesSold || 0) +
              Number(item.halfCratesSold || 0) / 2;
          }
        });
      }
    });

    return totals;
  }, [activeSales]);

  // ===================================================
  // DAILY / WEEKLY / MONTHLY / YEARLY SALES BREAKDOWN
  // ===================================================

  const periodSummary = useMemo(() => {
    const [yearPart, monthPart, dayPart] = salesPeriodDate
      .split("-")
      .map(Number);
    const referenceDate = new Date(yearPart, monthPart - 1, dayPart || 1);
    const start = new Date(referenceDate);
    const end = new Date(referenceDate);
    let periodLabel = "";

    if (salesPeriod === "daily") {
      periodLabel = referenceDate.toLocaleDateString("en-NG", {
        day: "numeric",
        month: "long",
        year: "numeric",
      });
    } else if (salesPeriod === "weekly") {
      // Farm sales week runs Sunday through Friday; Saturday is excluded.
      const sundayOffset = referenceDate.getDay();
      start.setDate(referenceDate.getDate() - sundayOffset);
      end.setTime(start.getTime());
      end.setDate(start.getDate() + 5);
      periodLabel = `${start.toLocaleDateString("en-NG", { day: "numeric", month: "short" })} – ${end.toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" })} (Sun–Fri)`;
    } else if (salesPeriod === "monthly") {
      start.setDate(1);
      end.setFullYear(
        referenceDate.getFullYear(),
        referenceDate.getMonth() + 1,
        0,
      );
      periodLabel = referenceDate.toLocaleDateString("en-NG", {
        month: "long",
        year: "numeric",
      });
    } else {
      start.setFullYear(referenceDate.getFullYear(), 0, 1);
      end.setFullYear(referenceDate.getFullYear(), 11, 31);
      periodLabel = String(referenceDate.getFullYear());
    }
    start.setHours(0, 0, 0, 0);
    end.setHours(23, 59, 59, 999);

    const server = periodSummaryData || {};
    const summary = server.summary || {};
    const categories = Array.isArray(server.categories)
      ? server.categories
      : EGG_CATEGORIES.map((category) => ({
          category: category.value,
          label: category.label,
          crates: 0,
          revenue: 0,
        }));
    const chart = Array.isArray(server.chart) ? server.chart : [];

    return {
      revenue: Number(summary.revenue || 0),
      received: Number(summary.received || 0),
      outstanding: Number(summary.outstanding || 0),
      transactions: Number(summary.transactions || 0),
      categories,
      chart,
      periodLabel,
      start,
      end,
    };
  }, [periodSummaryData, salesPeriod, salesPeriodDate]);

  // ===================================================
  // SELECTED CUSTOMER SUMMARY
  // ===================================================

  const historySummary = customerHistory?.summary || {};

  // ===================================================
  // RENDER
  // ===================================================

  return (
    <div className="space-y-6 p-4 md:p-6">
      <SaleAccessPanel
        saleType="egg"
        isSuperadmin={isSuperadmin}
        canRequest={user?.role === "manager"}
        onAccessChanged={loadSales}
      />
      {/* HEADER */}

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-800">Egg Sales</h1>
          <p className="mt-1 text-sm text-gray-500">
            Record egg sales, customer payments and outstanding balances.
          </p>
        </div>

        {editingId && (
          <div className="rounded-lg bg-yellow-50 px-4 py-2 text-sm font-medium text-yellow-800">
            {editingHasFinancialHistory
              ? canManageSales
                ? "Correcting invoice — original payment amounts are editable"
                : "Viewing correction restrictions — original payments are read-only"
              : "Editing sale"}
          </div>
        )}
      </div>

      {/* PERIOD SALES BREAKDOWN: superadmin only */}
      {isSuperadmin && (
        <section className="overflow-hidden rounded-2xl border border-emerald-100 bg-white shadow-sm">
          <div className="border-b border-emerald-100 bg-gradient-to-r from-emerald-50 via-white to-lime-50 p-5">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.18em] text-emerald-700">
                  Sales intelligence
                </p>
                <h2 className="mt-1 text-xl font-bold text-slate-800">
                  Egg Sales Breakdown
                </h2>
                <p className="mt-1 text-sm leading-6 text-slate-600">
                  Compare sales, payments and egg categories across a day, week,
                  month or year.
                </p>
              </div>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="inline-flex flex-wrap rounded-xl border border-emerald-100 bg-white p-1">
                  {[
                    { value: "daily", label: "Daily" },
                    { value: "weekly", label: "Weekly" },
                    { value: "monthly", label: "Monthly" },
                    { value: "yearly", label: "Yearly" },
                  ].map((period) => (
                    <button
                      key={period.value}
                      type="button"
                      onClick={() => setSalesPeriod(period.value)}
                      aria-pressed={salesPeriod === period.value}
                      className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${salesPeriod === period.value ? "bg-emerald-700 text-white shadow-sm" : "text-slate-600 hover:bg-emerald-50 hover:text-emerald-800"}`}
                    >
                      {period.label}
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-2 text-sm font-medium text-slate-600">
                  <span className="whitespace-nowrap">
                    {salesPeriod === "yearly"
                      ? "Choose year"
                      : salesPeriod === "monthly"
                        ? "Choose month"
                        : "Choose date"}
                  </span>
                  <input
                    type={
                      salesPeriod === "yearly"
                        ? "number"
                        : salesPeriod === "monthly"
                          ? "month"
                          : "date"
                    }
                    value={
                      salesPeriod === "yearly"
                        ? salesPeriodDate.slice(0, 4)
                        : salesPeriod === "monthly"
                          ? salesPeriodDate.slice(0, 7)
                          : salesPeriodDate
                    }
                    min={salesPeriod === "yearly" ? "2000" : undefined}
                    max={
                      salesPeriod === "yearly"
                        ? String(new Date().getFullYear() + 10)
                        : undefined
                    }
                    onChange={(event) => {
                      const value = event.target.value;
                      if (!value) return;
                      setSalesPeriodDate(
                        salesPeriod === "yearly"
                          ? `${value}-01-01`
                          : salesPeriod === "monthly"
                            ? `${value}-01`
                            : value,
                      );
                    }}
                    className="min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100"
                    aria-label="Select sales reporting period"
                  />
                </label>
              </div>
            </div>
            <p className="mt-3 text-sm font-semibold text-emerald-800">
              Showing: {periodSummary.periodLabel}
            </p>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Voided and deleted invoices are excluded from active sales
              figures. Older invoice details remain protected by the existing
              access rules.
            </p>
            {periodSummaryLoading && (
              <p className="mt-2 text-sm text-slate-500" role="status">
                Updating sales breakdown…
              </p>
            )}
            {periodSummaryError && (
              <p
                className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700"
                role="alert"
              >
                {periodSummaryError}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
            {[
              {
                label: "Sales revenue",
                value: formatCurrency(periodSummary.revenue),
                note: "Value of sales recorded",
                style: "text-blue-800 bg-blue-50",
              },
              {
                label: "Money received",
                value: formatCurrency(periodSummary.received),
                note: "Payments recorded",
                style: "text-green-800 bg-green-50",
              },
              {
                label: "Outstanding",
                value: formatCurrency(periodSummary.outstanding),
                note: "Unpaid balance for this period",
                style: "text-rose-800 bg-rose-50",
              },
              {
                label: "Transactions",
                value: periodSummary.transactions.toLocaleString(),
                note: "Number of active sale records",
                style: "text-slate-800 bg-slate-50",
              },
            ].map((metric) => (
              <div
                key={metric.label}
                className={`rounded-xl p-4 ${metric.style}`}
              >
                <p className="text-sm font-medium opacity-80">{metric.label}</p>
                <p className="mt-2 break-words text-2xl font-bold tracking-tight">
                  {metric.value}
                </p>
                <p className="mt-1 text-xs opacity-75">{metric.note}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-4 px-4 pb-4 xl:grid-cols-[1.5fr_1fr]">
            <div className="rounded-xl border border-slate-100 p-4">
              <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="font-semibold text-slate-800">
                    {salesPeriod === "yearly"
                      ? "Monthly trend"
                      : salesPeriod === "daily"
                        ? "Sales for selected day"
                        : "Sales trend"}
                  </h3>
                  <p className="mt-1 text-xs text-slate-500">
                    Revenue compared with payments received
                  </p>
                </div>
                <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
                  {periodSummary.chart.length}{" "}
                  {salesPeriod === "yearly"
                    ? "months with sales"
                    : salesPeriod === "daily"
                      ? "day"
                      : "days with sales"}
                </span>
              </div>
              {periodSummary.chart.length ? (
                <div className="h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={periodSummary.chart}
                      margin={{ top: 8, right: 8, left: 4, bottom: 4 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis
                        dataKey="label"
                        tick={{ fill: "#64748B", fontSize: 11 }}
                        axisLine={{ stroke: "#CBD5E1" }}
                        tickLine={false}
                      />
                      <YAxis
                        tickFormatter={(value) =>
                          value >= 1000000
                            ? `₦${(value / 1000000).toFixed(1)}m`
                            : value >= 1000
                              ? `₦${(value / 1000).toFixed(0)}k`
                              : `₦${value}`
                        }
                        tick={{ fill: "#64748B", fontSize: 11 }}
                        axisLine={false}
                        tickLine={false}
                        width={62}
                      />
                      <Tooltip
                        formatter={(value) => formatCurrency(value)}
                        contentStyle={{
                          borderRadius: 10,
                          border: "1px solid #E2E8F0",
                        }}
                      />
                      <Legend />
                      <Bar
                        dataKey="revenue"
                        name="Sales revenue"
                        fill="#2563EB"
                        radius={[5, 5, 0, 0]}
                        maxBarSize={36}
                      />
                      <Bar
                        dataKey="received"
                        name="Received"
                        fill="#16A34A"
                        radius={[5, 5, 0, 0]}
                        maxBarSize={36}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="flex h-64 items-center justify-center rounded-lg bg-slate-50 px-5 text-center text-sm text-slate-500">
                  {periodSummaryLoading
                    ? "Loading sales for this period…"
                    : "No egg sales were recorded for this period."}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-100 p-4">
              <h3 className="font-semibold text-slate-800">
                Egg category breakdown
              </h3>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                Full and half crates sold during the selected period. Loose eggs
                are excluded from crate totals.
              </p>
              <div className="mt-4 space-y-3">
                {periodSummary.categories.map((category) => {
                  const maxCrates = Math.max(
                    1,
                    ...periodSummary.categories.map((item) => item.crates),
                  );
                  return (
                    <div key={category.label}>
                      <div className="mb-1 flex items-center justify-between gap-3 text-sm">
                        <span className="font-medium text-slate-700">
                          {category.label}
                        </span>
                        <span className="font-semibold tabular-nums text-slate-800">
                          {category.crates.toLocaleString(undefined, {
                            maximumFractionDigits: 1,
                          })}{" "}
                          crates
                        </span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-emerald-600 transition-all"
                          style={{
                            width: `${Math.min(100, (category.crates / maxCrates) * 100)}%`,
                          }}
                        />
                      </div>
                      <p className="mt-1 text-right text-xs text-slate-500">
                        Category item subtotal:{" "}
                        {formatCurrency(category.revenue)}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* KPI CARDS */}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <p className="text-sm text-gray-500">Transactions</p>
          <p className="mt-1 text-2xl font-bold text-gray-800">
            {totalTransactions.toLocaleString()}
          </p>
        </div>

        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <p className="text-sm text-gray-500">Sales Revenue</p>
          <p className="mt-1 text-2xl font-bold text-blue-700">
            {formatCurrency(totalRevenue)}
          </p>
        </div>

        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <p className="text-sm text-gray-500">Amount Received</p>
          <p className="mt-1 text-2xl font-bold text-green-700">
            {formatCurrency(amountReceived)}
          </p>
        </div>

        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <p className="text-sm text-gray-500">Outstanding</p>
          <p className="mt-1 text-2xl font-bold text-red-600">
            {formatCurrency(outstandingBalance)}
          </p>
        </div>

        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <p className="text-sm text-gray-500">Paid Sales</p>
          <p className="mt-1 text-2xl font-bold text-green-700">
            {paidCount.toLocaleString()}
          </p>
        </div>
      </div>

      {/* CUSTOMERS WITH OUTSTANDING BALANCES: manager and superadmin only */}
      {(isSuperadmin || user?.role === "manager") && (
        <section className="overflow-hidden rounded-2xl border border-amber-200 bg-white shadow-sm">
          <div className="flex flex-col gap-3 border-b border-amber-100 bg-amber-50 p-4 md:flex-row md:items-center md:justify-between">
            <div className="flex items-start gap-3">
              <div
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-xl"
                aria-hidden="true"
              >
                ⚠️
              </div>
              <div>
                <h2 className="text-lg font-bold text-amber-950">
                  Customers Owing
                </h2>
                <p className="mt-1 text-sm text-amber-800">
                  All-time outstanding balances. Managers see debt summaries
                  even when the original sale is older than 24 hours.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <div className="rounded-lg border border-amber-200 bg-white px-3 py-2">
                <p className="text-xs text-gray-500">Customers owing</p>
                <p className="text-lg font-bold text-amber-800">
                  {totalOutstandingCustomers.toLocaleString()}
                </p>
              </div>
              <div className="rounded-lg border border-red-200 bg-white px-3 py-2">
                <p className="text-xs text-gray-500">Total outstanding</p>
                <p className="text-lg font-bold text-red-700">
                  {formatCurrency(
                    outstandingCustomers.reduce(
                      (sum, customer) => sum + customer.outstanding,
                      0,
                    ),
                  )}
                </p>
              </div>
            </div>
          </div>

          <div className="p-4">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-gray-600">
                {totalOutstandingCustomers === 0
                  ? "All recorded customer balances are settled."
                  : `${totalOutstandingCustomers} customer${totalOutstandingCustomers === 1 ? "" : "s"} currently have money outstanding.`}
              </p>
              <input
                type="search"
                value={outstandingSearch}
                onChange={(event) => setOutstandingSearch(event.target.value)}
                placeholder="Find owing customer..."
                aria-label="Search customers with outstanding balances"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-amber-500 sm:max-w-xs"
              />
            </div>

            {outstandingLoading ? (
              <p className="rounded-lg bg-gray-50 p-6 text-center text-sm text-gray-500">
                Loading outstanding balances...
              </p>
            ) : filteredOutstandingCustomers.length === 0 ? (
              <div className="rounded-xl border border-dashed border-gray-300 p-8 text-center">
                <p className="font-semibold text-gray-700">
                  {outstandingCustomers.length === 0
                    ? "No outstanding customers"
                    : "No customers match your search"}
                </p>
                <p className="mt-1 text-sm text-gray-500">
                  {outstandingCustomers.length === 0
                    ? "Customers with unpaid balances will appear here automatically."
                    : "Try another customer name or phone number."}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-gray-200">
                <table className="min-w-[850px] w-full text-left text-sm">
                  <thead className="bg-gray-50 text-xs uppercase tracking-wide text-gray-500">
                    <tr>
                      <th className="px-4 py-3">Customer</th>
                      <th className="px-4 py-3">Phone</th>
                      <th className="px-4 py-3">Outstanding</th>
                      <th className="px-4 py-3">Invoices owing</th>
                      <th className="px-4 py-3">Last sale</th>
                      <th className="px-4 py-3">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filteredOutstandingCustomers.map((customer) => (
                      <tr key={customer.key} className="hover:bg-amber-50/60">
                        <td className="px-4 py-3 font-semibold text-gray-800">
                          {customer.name}
                        </td>
                        <td className="px-4 py-3 text-gray-600">
                          {customer.phone || "Not provided"}
                        </td>
                        <td className="px-4 py-3 font-bold text-red-700">
                          {formatCurrency(customer.outstanding)}
                        </td>
                        <td className="px-4 py-3">
                          <span className="inline-flex rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">
                            {customer.invoiceCount} invoice
                            {customer.invoiceCount === 1 ? "" : "s"}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-gray-600">
                          {formatDate(customer.lastSale)}
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() =>
                              viewOutstandingCustomerSales(customer)
                            }
                            className="whitespace-nowrap rounded-lg border border-green-700 px-3 py-2 text-xs font-semibold text-green-800 hover:bg-green-50"
                          >
                            {isSuperadmin ? "View sales" : "View recent sales"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      {/* SALES FORM */}

      <form
        onSubmit={handleSubmit}
        className="space-y-5 rounded-2xl border bg-gray-50 p-4 shadow-sm md:p-6"
      >
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-gray-800">
              {editingId ? "Edit Egg Sale" : "Record Egg Sale"}
            </h2>
            <p className="text-sm text-gray-500">
              Select a customer and enter the egg quantities.
            </p>
            {editingId && editingHasFinancialHistory && (
              <p className="mt-2 max-w-3xl rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
                This invoice has financial history. Its customer cannot be
                changed.{" "}
                {canManageSales
                  ? "Managers and superadmins can correct egg quantities, discount, transport charges and original payment amounts. Customer-credit changes must be reconciled and every correction recorded in the audit trail."
                  : "Original payment segments and invoice totals are read-only. Staff should use Add Payment to record additional receipts."}
              </p>
            )}
          </div>

          {editingId && (
            <button
              type="button"
              onClick={cancelEdit}
              className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100"
            >
              Cancel Edit
            </button>
          )}
        </div>

        {/* CUSTOMER */}

        <div className="rounded-xl border bg-white p-4">
          <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="font-semibold text-gray-800">Customer</h3>
              <p className="text-xs text-gray-500">
                Search an existing customer or create a new one.
              </p>
            </div>

            {canChangeSaleCustomer && (
              <button
                type="button"
                onClick={() => setShowQuickAddCustomer(true)}
                className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700"
              >
                + New Customer
              </button>
            )}
          </div>

          <div className="relative">
            <div className="flex flex-col gap-2 md:flex-row">
              <div className="relative flex-1">
                <input
                  type="text"
                  value={customerSearch}
                  disabled={!canChangeSaleCustomer}
                  onChange={(event) => {
                    setCustomerSearch(event.target.value);
                    setShowCustomerDropdown(true);

                    if (selectedCustomer) {
                      setSelectedCustomer(null);
                      setCustomerHistory(null);
                      setCreditToApply("0");

                      setFormData((previous) => ({
                        ...previous,
                        customerId: "",
                        customer: event.target.value,
                        phone: "",
                      }));
                    }
                  }}
                  onFocus={() => setShowCustomerDropdown(true)}
                  placeholder="Search customer by name, phone or email..."
                  className="w-full rounded-lg border border-gray-300 px-4 py-3 text-sm outline-none focus:border-green-500"
                />

                {showCustomerDropdown && canChangeSaleCustomer && (
                  <div className="absolute z-30 mt-1 max-h-72 w-full overflow-auto rounded-lg border bg-white shadow-lg">
                    {customerLoading ? (
                      <div className="p-4 text-sm text-gray-500">
                        Loading customers...
                      </div>
                    ) : filteredCustomers.length > 0 ? (
                      filteredCustomers.map((customer) => (
                        <button
                          type="button"
                          key={customer._id}
                          onClick={() => selectCustomer(customer)}
                          className="block w-full border-b px-4 py-3 text-left last:border-b-0 hover:bg-green-50"
                        >
                          <div className="font-medium text-gray-800">
                            {customer.name}
                          </div>
                          <div className="mt-1 text-xs text-gray-500">
                            {customer.phone || "No phone"}
                            {customer.email ? ` • ${customer.email}` : ""}
                          </div>
                        </button>
                      ))
                    ) : (
                      <div className="p-4 text-sm text-gray-500">
                        No matching customer found.
                      </div>
                    )}
                  </div>
                )}
              </div>

              {selectedCustomer && canChangeSaleCustomer && (
                <button
                  type="button"
                  onClick={clearSelectedCustomer}
                  className="rounded-lg border border-red-300 px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-600">
                Customer Name
              </label>
              <input
                name="customer"
                value={formData.customer}
                onChange={handleChange}
                disabled={!canChangeSaleCustomer}
                required
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-green-500"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-gray-600">
                Phone
              </label>
              <input
                name="phone"
                value={formData.phone}
                onChange={handleChange}
                disabled={!canChangeSaleCustomer}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-green-500 disabled:cursor-not-allowed disabled:bg-gray-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-gray-600">
                Sale Date
              </label>
              <div className="flex w-full items-stretch gap-2">
                <input
                  type="text"
                  name="date"
                  value={dateInput}
                  onChange={handleChange}
                  placeholder="DD/MM/YYYY"
                  inputMode="numeric"
                  pattern="\d{2}/\d{2}/\d{4}"
                  title="Enter date as DD/MM/YYYY, for example 05/10/2026"
                  autoComplete="off"
                  required
                  className="min-w-0 flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-green-500"
                />
                <FastDatePicker
                  value={parseDateDMY(dateInput) || formData.date || ""}
                  onChange={handleCalendarDateChange}
                />
              </div>
            </div>
          </div>

          {selectedCustomer && (
            <div className="mt-4 rounded-lg bg-green-50 p-3 text-sm text-green-800">
              <span className="font-semibold">Selected customer:</span>{" "}
              {selectedCustomer.name}
              {selectedCustomer.phone ? ` • ${selectedCustomer.phone}` : ""}
              {selectedCustomer.customerType
                ? ` • ${selectedCustomer.customerType}`
                : ""}
            </div>
          )}
        </div>

        {/* CUSTOMER HISTORY */}

        {selectedCustomer && (
          <div className="rounded-xl border bg-white p-4">
            <h3 className="font-semibold text-gray-800">
              Customer Purchase History
            </h3>

            {historyLoading ? (
              <p className="mt-3 text-sm text-gray-500">
                Loading customer history...
              </p>
            ) : (
              <>
                <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
                  <div className="rounded-lg bg-gray-50 p-3">
                    <p className="text-xs text-gray-500">Transactions</p>
                    <p className="mt-1 font-bold">
                      {Number(
                        historySummary.transactionCount || 0,
                      ).toLocaleString()}
                    </p>
                  </div>

                  <div className="rounded-lg bg-gray-50 p-3">
                    <p className="text-xs text-gray-500">Purchases</p>
                    <p className="mt-1 font-bold">
                      {formatCurrency(historySummary.totalPurchases || 0)}
                    </p>
                  </div>

                  <div className="rounded-lg bg-gray-50 p-3">
                    <p className="text-xs text-gray-500">Total Paid</p>
                    <p className="mt-1 font-bold text-green-700">
                      {formatCurrency(historySummary.totalPaid || 0)}
                    </p>
                  </div>

                  <div className="rounded-lg bg-gray-50 p-3">
                    <p className="text-xs text-gray-500">Outstanding</p>
                    <p className="mt-1 font-bold text-red-600">
                      {formatCurrency(historySummary.totalOutstanding || 0)}
                    </p>
                  </div>
                </div>

                <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
                        Available customer credit
                      </p>
                      <p className="mt-1 text-xl font-bold text-emerald-900">
                        {historyLoading
                          ? "Loading..."
                          : formatCurrency(availableCustomerCredit)}
                      </p>
                      <p className="mt-1 text-xs text-emerald-800">
                        This is the customer's unused credit balance, separate
                        from cash received.
                      </p>
                    </div>

                    {!editingId && (
                      <div className="w-full sm:max-w-xs">
                        <label className="mb-1 block text-xs font-semibold text-gray-700">
                          Apply credit to this sale
                        </label>
                        <input
                          type="number"
                          min="0"
                          max={maximumCreditToApply}
                          step="0.01"
                          value={creditToApply}
                          onChange={(event) =>
                            setCreditToApply(event.target.value)
                          }
                          disabled={
                            historyLoading || availableCustomerCredit <= 0
                          }
                          placeholder="0"
                          className="w-full rounded-lg border border-emerald-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-600 disabled:cursor-not-allowed disabled:bg-gray-100"
                        />
                        <p className="mt-1 text-xs text-gray-600">
                          Maximum applicable now:{" "}
                          {formatCurrency(maximumCreditToApply)}
                        </p>
                        {creditInputInvalid && (
                          <p className="mt-1 text-xs font-medium text-red-600">
                            Enter an amount within the available credit and
                            remaining invoice balance.
                          </p>
                        )}
                      </div>
                    )}

                    {editingId && editingCreditApplied > 0 && (
                      <p className="text-sm font-semibold text-emerald-900">
                        Credit already applied to this invoice:{" "}
                        {formatCurrency(editingCreditApplied)}
                      </p>
                    )}
                  </div>
                </div>

                {Array.isArray(customerHistory?.sales) &&
                  customerHistory.sales.length > 0 && (
                    <div className="mt-4 overflow-x-auto">
                      <table className="min-w-full text-sm">
                        <thead>
                          <tr className="border-b text-left text-xs uppercase text-gray-500">
                            <th className="px-3 py-2">Invoice</th>
                            <th className="px-3 py-2">Date</th>
                            <th className="px-3 py-2">Total</th>
                            <th className="px-3 py-2">Cash Received</th>
                            <th className="px-3 py-2">Credit Used</th>
                            <th className="px-3 py-2">Balance</th>
                            <th className="px-3 py-2">Status</th>
                          </tr>
                        </thead>

                        <tbody>
                          {customerHistory.sales
                            .slice(0, 5)
                            .map((historySale) => (
                              <tr
                                key={historySale._id}
                                className="border-b last:border-0"
                              >
                                <td className="px-3 py-3 font-medium">
                                  {historySale.invoiceNumber}
                                </td>
                                <td className="px-3 py-3">
                                  {formatDate(historySale.date)}
                                </td>
                                <td className="px-3 py-3">
                                  {formatCurrency(historySale.totalAmount)}
                                </td>
                                <td className="px-3 py-3">
                                  {Array.isArray(historySale.payments) &&
                                  historySale.payments.length > 0 ? (
                                    <div className="space-y-1">
                                      {historySale.payments.map(
                                        (payment, index) => (
                                          <div
                                            key={payment._id || index}
                                            className="text-xs"
                                          >
                                            <span className="font-semibold">
                                              {payment.method}:
                                            </span>{" "}
                                            {formatCurrency(payment.amount)}
                                          </div>
                                        ),
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-xs">
                                      {historySale.paymentMethod || "-"}
                                    </span>
                                  )}
                                </td>
                                <td className="px-3 py-3 font-medium text-green-700">
                                  {formatCurrency(historySale.amountPaid)}
                                </td>
                                <td className="px-3 py-3 font-medium text-emerald-700">
                                  {formatCurrency(historySale.creditApplied)}
                                </td>
                                <td className="px-3 py-3 font-medium text-red-600">
                                  {formatCurrency(historySale.balance)}
                                </td>
                                <td className="px-3 py-3">
                                  <span className="rounded-full bg-gray-100 px-2 py-1 text-xs font-medium">
                                    {historySale.status}
                                  </span>
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  )}
              </>
            )}
          </div>
        )}

        {/* EGG CATEGORIES */}

        <div className="rounded-xl border bg-white p-4">
          <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="font-semibold text-gray-800">Egg Categories</h3>
              <p className="text-xs text-gray-500">
                Enter full crates, half crates (15 eggs each), and loose eggs
                for each category.
              </p>
            </div>

            <button
              type="button"
              onClick={addLineItem}
              disabled={!canEditSaleDetails}
              className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              + Add Category
            </button>
          </div>

          <div className="space-y-3">
            {lineItemsWithSubtotal.map((item, index) => (
              <div key={index} className="rounded-xl border bg-gray-50 p-3">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-gray-600">
                      Egg Category
                    </label>
                    <select
                      value={item.category}
                      disabled={!canEditSaleDetails}
                      onChange={(event) =>
                        updateLineItem(index, "category", event.target.value)
                      }
                      className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm outline-none focus:border-green-500"
                    >
                      {EGG_CATEGORIES.map((category) => {
                        const alreadyUsed = lineItems.some(
                          (line, lineIndex) =>
                            lineIndex !== index &&
                            line.category === category.value,
                        );

                        return (
                          <option
                            key={category.value}
                            value={category.value}
                            disabled={alreadyUsed}
                          >
                            {category.label} —{" "}
                            {formatCurrency(
                              EGG_CATEGORY_PRICES[category.value],
                            )}{" "}
                            / crate
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium text-gray-600">
                      Crates
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={item.cratesSold}
                      disabled={!canEditSaleDetails}
                      onChange={(event) =>
                        updateLineItem(index, "cratesSold", event.target.value)
                      }
                      className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm outline-none focus:border-green-500"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium text-gray-600">
                      Half Crates (15 eggs)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={item.halfCratesSold ?? ""}
                      disabled={!canEditSaleDetails}
                      onChange={(event) =>
                        updateLineItem(
                          index,
                          "halfCratesSold",
                          event.target.value,
                        )
                      }
                      className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm outline-none focus:border-green-500"
                    />
                    <p className="mt-1 text-xs text-gray-500">
                      {formatCurrency(item.halfCratePrice)} each
                    </p>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium text-gray-600">
                      Loose Eggs
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={item.looseEggs}
                      disabled={!canEditSaleDetails}
                      onChange={(event) =>
                        updateLineItem(index, "looseEggs", event.target.value)
                      }
                      className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm outline-none focus:border-green-500"
                    />
                  </div>

                  <div className="flex items-end gap-2">
                    <div className="flex-1 rounded-lg bg-white px-3 py-2">
                      <p className="text-xs text-gray-500">Subtotal</p>
                      <p className="font-bold text-gray-800">
                        {formatCurrency(item.subtotal)}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => removeLineItem(index)}
                      disabled={!canEditSaleDetails || lineItems.length === 1}
                      className="rounded-lg border border-red-300 px-3 py-2 text-sm font-medium text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* EXTRA CHARGES */}

        <div className="rounded-xl border bg-white p-4">
          <h3 className="mb-4 font-semibold text-gray-800">
            Charges & Adjustments
          </h3>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-600">
                Discount
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                name="discount"
                value={formData.discount}
                onChange={handleChange}
                disabled={!canEditSaleDetails}
                placeholder="0"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-green-500"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-gray-600">
                Transport Charge
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                name="transportCharge"
                value={formData.transportCharge}
                onChange={handleChange}
                disabled={!canEditSaleDetails}
                placeholder="0"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-green-500"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-gray-600">
                Remarks
              </label>
              <input
                type="text"
                name="remarks"
                value={formData.remarks}
                onChange={handleChange}
                placeholder="Optional remarks"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-green-500"
              />
            </div>
          </div>
        </div>

        {/* SEGMENTED PAYMENTS */}

        <div className="rounded-xl border bg-white p-4">
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="font-semibold text-gray-800">Payment Breakdown</h3>
              <p className="mt-1 text-xs text-gray-500">
                Customers can pay using Cash, Transfer, POS, or a combination of
                methods.
              </p>
              {editingId && editingHasFinancialHistory && (
                <p className="mt-2 text-xs font-medium text-amber-700">
                  {canManageSales
                    ? "Managers and superadmins can edit original payment methods and amounts. The invoice balance and customer credit will be recalculated, and every correction will be recorded in the audit log."
                    : "Original payment segments are read-only for staff. Use Add Payment to record a new receipt."}
                </p>
              )}
            </div>
            {canEditPaymentSegments && (
              <button
                type="button"
                onClick={addPaymentRow}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
              >
                + Add Payment
              </button>
            )}
          </div>

          <div className="space-y-3">
            {payments.map((payment, index) => (
              <div
                key={index}
                className="grid grid-cols-1 gap-3 rounded-xl border bg-gray-50 p-3 md:grid-cols-[1fr_1fr_auto]"
              >
                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-600">
                    Payment Method
                  </label>
                  <select
                    value={payment.method}
                    disabled={!canEditPaymentSegments}
                    onChange={(event) =>
                      handlePaymentChange(index, "method", event.target.value)
                    }
                    className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-500"
                  >
                    {PAYMENT_METHODS.map((method) => (
                      <option key={method} value={method}>
                        {method}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-600">
                    Amount
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={payment.amount}
                    disabled={!canEditPaymentSegments}
                    onChange={(event) =>
                      handlePaymentChange(index, "amount", event.target.value)
                    }
                    placeholder="0"
                    className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-500"
                  />
                </div>

                <div className="flex items-end">
                  <button
                    type="button"
                    onClick={() => removePaymentRow(index)}
                    disabled={!canEditPaymentSegments || payments.length === 1}
                    className="w-full rounded-lg border border-red-300 px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40 md:w-auto"
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            {paymentBreakdown.map((item) => (
              <div key={item.method} className="rounded-lg bg-gray-50 p-3">
                <p className="text-xs text-gray-500">{item.method}</p>
                <p className="mt-1 font-bold text-gray-800">
                  {formatCurrency(item.amount)}
                </p>
              </div>
            ))}

            <div className="rounded-lg bg-green-50 p-3">
              <p className="text-xs text-green-700">Total Paid</p>
              <p className="mt-1 font-bold text-green-800">
                {formatCurrency(totalPayments)}
              </p>
            </div>
          </div>

          {overpaymentCredit > 0 && (
            <div
              className={`mt-4 rounded-lg border p-3 text-sm ${
                formData.customerId
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-amber-200 bg-amber-50 text-amber-800"
              }`}
            >
              {formData.customerId ? (
                <>
                  <p className="font-semibold">Customer overpayment detected</p>
                  <div className="mt-2 flex flex-wrap justify-between gap-2">
                    <span>Cash received: {formatCurrency(totalPayments)}</span>
                    <span>Invoice total: {formatCurrency(grandTotal)}</span>
                    <span className="font-bold">
                      Credit to create: {formatCurrency(overpaymentCredit)}
                    </span>
                  </div>
                  <p className="mt-2 text-xs">
                    The invoice will be marked as paid. The excess will be added
                    to this registered customer's credit balance; it will not
                    increase sales revenue.
                  </p>
                </>
              ) : (
                <>
                  <p className="font-semibold">
                    A registered customer is required for an overpayment.
                  </p>
                  <p className="mt-1 text-xs">
                    Select an existing customer or create a customer record
                    before saving. The excess{" "}
                    {formatCurrency(overpaymentCredit)} must be assigned to a
                    customer credit account.
                  </p>
                </>
              )}
            </div>
          )}
        </div>

        {/* TOTALS */}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border bg-white p-4">
            <h3 className="mb-4 font-semibold text-gray-800">Sale Summary</h3>

            <div className="space-y-3">
              <div className="flex justify-between text-sm">
                <span className="text-gray-600">Eggs Subtotal</span>
                <span className="font-medium">
                  {formatCurrency(itemsTotal)}
                </span>
              </div>

              <div className="flex justify-between text-sm">
                <span className="text-gray-600">Transport</span>
                <span className="font-medium">
                  {formatCurrency(formData.transportCharge)}
                </span>
              </div>

              <div className="flex justify-between text-sm">
                <span className="text-gray-600">Discount</span>
                <span className="font-medium text-red-600">
                  -{formatCurrency(formData.discount)}
                </span>
              </div>

              <div className="border-t pt-3">
                <div className="flex justify-between">
                  <span className="font-bold text-gray-800">Grand Total</span>
                  <span className="text-xl font-bold text-gray-900">
                    {formatCurrency(grandTotal)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-xl border bg-white p-4">
            <h3 className="mb-4 font-semibold text-gray-800">
              Payment Summary
            </h3>

            <div className="space-y-3">
              <div className="flex justify-between text-sm">
                <span className="text-gray-600">Total Paid</span>
                <span className="font-bold text-green-700">
                  {formatCurrency(totalPayments)}
                </span>
              </div>

              <div className="flex justify-between text-sm">
                <span className="text-gray-600">Customer Credit Applied</span>
                <span className="font-semibold text-emerald-700">
                  {formatCurrency(creditAppliedForPreview)}
                </span>
              </div>

              <div className="flex justify-between text-sm">
                <span className="text-gray-600">Balance</span>
                <span
                  className={`font-bold ${
                    balance > 0 ? "text-red-600" : "text-green-600"
                  }`}
                >
                  {formatCurrency(balance)}
                </span>
              </div>

              <div className="flex justify-between border-t pt-3">
                <span className="font-semibold">Status</span>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-bold ${
                    paymentStatus === "Paid"
                      ? "bg-green-100 text-green-700"
                      : paymentStatus === "Part Paid"
                        ? "bg-yellow-100 text-yellow-700"
                        : "bg-red-100 text-red-700"
                  }`}
                >
                  {paymentStatus}
                </span>
              </div>

              {historicalOverpaymentPreview > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  This correction creates an excess of{" "}
                  <strong>
                    {formatCurrency(historicalOverpaymentPreview)}
                  </strong>{" "}
                  based on the corrected payment breakdown. The backend will
                  reconcile the excess against the customer's credit account.
                </div>
              )}

              {creditToRestorePreview > 0 && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
                  Reducing this invoice total will restore{" "}
                  <strong>{formatCurrency(creditToRestorePreview)}</strong> of
                  previously applied customer credit. The backend will post the
                  adjustment to the customer's credit ledger.
                </div>
              )}

              {normalizedPayments.length > 1 && (
                <div className="rounded-lg bg-blue-50 p-3 text-xs text-blue-700">
                  Multiple payment methods will be saved as{" "}
                  <strong>Mixed</strong> by the server.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* FORM BUTTONS */}

        <div className="flex flex-col gap-3 sm:flex-row sm:justify-end">
          {editingId && (
            <button
              type="button"
              onClick={cancelEdit}
              disabled={saving}
              className="rounded-lg border border-gray-300 bg-white px-5 py-3 text-sm font-semibold text-gray-700 hover:bg-gray-100 disabled:opacity-50"
            >
              Cancel
            </button>
          )}

          <button
            type="submit"
            disabled={saving || !canSubmitSale}
            className="rounded-lg bg-green-600 px-6 py-3 text-sm font-semibold text-white hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving
              ? "Saving..."
              : editingId
                ? "Update Egg Sale"
                : "Save Egg Sale"}
          </button>
        </div>
      </form>

      {/* CHARTS */}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        {/* PAYMENT STATUS DONUT */}

        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <h2 className="mb-4 font-semibold text-gray-800">Payment Status</h2>

          {paymentStatusTotal > 0 ? (
            <div className="relative h-72">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={paymentStatusData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={58}
                    outerRadius={90}
                    paddingAngle={2}
                    stroke="#ffffff"
                    strokeWidth={2}
                  >
                    {paymentStatusData.map((entry) => (
                      <Cell
                        key={entry.name}
                        fill={entry.color}
                        stroke={entry.color}
                      />
                    ))}
                  </Pie>

                  <Tooltip
                    formatter={(value, name) => [
                      Number(value).toLocaleString(),
                      name,
                    ]}
                  />

                  <Legend
                    verticalAlign="bottom"
                    iconType="circle"
                    formatter={(value) => (
                      <span className="text-sm text-gray-600">{value}</span>
                    )}
                  />
                </PieChart>
              </ResponsiveContainer>

              <div className="pointer-events-none absolute inset-0 flex items-center justify-center pb-8">
                <div className="text-center">
                  <p className="text-3xl font-bold text-gray-500">
                    {paymentStatusTotal.toLocaleString()}
                  </p>
                  <p className="mt-1 text-xs font-medium text-gray-400">
                    Total
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex h-72 items-center justify-center text-sm text-gray-500">
              No payment data yet.
            </div>
          )}
        </div>

        {/* REVENUE CHART */}

        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <h2 className="mb-4 font-semibold text-gray-800">Recent Revenue</h2>

          {revenueChartData.length > 0 ? (
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={revenueChartData}
                  margin={{ top: 10, right: 10, left: 10, bottom: 5 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />

                  <XAxis
                    dataKey="label"
                    tick={{ fill: "#6B7280", fontSize: 12 }}
                    axisLine={{ stroke: "#D1D5DB" }}
                    tickLine={false}
                  />

                  <YAxis
                    tickFormatter={(value) => formatCurrency(value)}
                    tick={{ fill: "#6B7280", fontSize: 12 }}
                    axisLine={false}
                    tickLine={false}
                  />

                  <Tooltip
                    formatter={(value) => formatCurrency(value)}
                    contentStyle={{
                      backgroundColor: "#FFFFFF",
                      border: "1px solid #E5E7EB",
                      borderRadius: "10px",
                      boxShadow: "0 4px 12px rgba(0,0,0,0.08)",
                    }}
                  />

                  <Legend />

                  <Bar
                    dataKey="revenue"
                    name="Revenue"
                    fill="#16A34A"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={45}
                  />

                  <Bar
                    dataKey="paid"
                    name="Paid"
                    fill="#2563EB"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={45}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="flex h-72 items-center justify-center text-sm text-gray-500">
              No revenue data yet.
            </div>
          )}
        </div>
      </div>

      {/* EGG CATEGORY SUMMARY */}

      <div className="rounded-xl border bg-white p-4 shadow-sm">
        <h2 className="mb-4 font-semibold text-gray-800">
          Crates Sold by Category
        </h2>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {EGG_CATEGORIES.map((category) => (
            <div key={category.value} className="rounded-lg bg-gray-50 p-3">
              <p className="text-xs text-gray-500">{category.label}</p>
              <p className="mt-1 text-lg font-bold">
                {Number(categoryTotals[category.value] || 0).toLocaleString()}
              </p>
              <p className="text-xs text-gray-400">crates</p>
            </div>
          ))}
        </div>
      </div>

      {/* SALES LIST */}

      <div
        id="egg-sales-records"
        className="scroll-mt-6 rounded-2xl border bg-white shadow-sm"
      >
        <div className="border-b p-4">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
            <div>
              <h2 className="font-semibold text-gray-800">Egg Sales Records</h2>
              <p className="text-xs text-gray-500">
                {filteredSales.length.toLocaleString()} record
                {filteredSales.length === 1 ? "" : "s"} found
              </p>
            </div>

            <div className="flex flex-col gap-2 md:flex-row">
              <input
                type="text"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search invoice, customer or phone..."
                className="rounded-lg border border-gray-300 px-4 py-2 text-sm outline-none focus:border-green-500 md:w-72"
              />

              <select
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
                className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm outline-none focus:border-green-500"
              >
                <option value="All">All Statuses</option>
                <option value="Paid">Paid</option>
                <option value="Part Paid">Part Paid</option>
                <option value="Unpaid">Unpaid</option>
                {isSuperadmin && <option value="Voided">Voided</option>}
              </select>

              {isSuperadmin && (
                <button
                  type="button"
                  onClick={() => setShowDeleted((previous) => !previous)}
                  className={`rounded-lg px-4 py-2 text-sm font-medium ${
                    showDeleted
                      ? "bg-red-600 text-white"
                      : "border border-gray-300 bg-white text-gray-700"
                  }`}
                >
                  {showDeleted ? "Showing Deleted" : "Show Deleted"}
                </button>
              )}

              <button
                type="button"
                onClick={loadSales}
                className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100"
              >
                Refresh
              </button>
            </div>
          </div>
        </div>

        {loading ? (
          <div className="p-10 text-center text-sm text-gray-500">
            Loading egg sales...
          </div>
        ) : paginatedSales.length === 0 ? (
          <div className="p-10 text-center text-sm text-gray-500">
            No egg sales found.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="min-w-[1300px] w-full text-sm">
                <thead className="bg-gray-50">
                  <tr className="text-left text-xs uppercase text-gray-500">
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Invoice</th>
                    <th className="px-4 py-3">Customer</th>
                    <th className="px-4 py-3">Phone</th>
                    <th className="px-4 py-3">Categories</th>
                    <th className="px-4 py-3">Total</th>
                    <th className="px-4 py-3">Cash Received</th>
                    <th className="px-4 py-3">Credit Used</th>
                    <th className="px-4 py-3">Balance</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Method</th>
                    <th className="px-4 py-3">Payment Breakdown</th>
                    <th className="px-4 py-3">Actions</th>
                  </tr>
                </thead>

                <tbody>
                  {paginatedSales.map((sale) => (
                    <tr
                      key={sale._id}
                      className={`border-t align-top hover:bg-gray-50 ${
                        sale.isVoided ? "bg-rose-50/50" : ""
                      }`}
                    >
                      <td className="px-4 py-4 whitespace-nowrap">
                        {formatDate(sale.date)}
                      </td>

                      <td className="px-4 py-4 whitespace-nowrap font-semibold">
                        <div>{sale.invoiceNumber}</div>
                        {sale.isVoided && sale.voidReason && (
                          <p
                            className="mt-1 max-w-[220px] whitespace-normal text-[11px] font-normal text-rose-700"
                            title={sale.voidReason}
                          >
                            Reason: {sale.voidReason}
                          </p>
                        )}
                      </td>

                      <td className="px-4 py-4">
                        <div className="font-medium">{sale.customer}</div>
                      </td>

                      <td className="px-4 py-4 whitespace-nowrap">
                        {sale.phone || "-"}
                      </td>

                      <td className="px-4 py-4">
                        {Array.isArray(sale.lineItems) &&
                        sale.lineItems.length > 0 ? (
                          <div className="space-y-1">
                            {sale.lineItems.map((item, index) => (
                              <div key={item._id || index} className="text-xs">
                                <span className="font-semibold">
                                  {EGG_CATEGORIES.find(
                                    (category) =>
                                      category.value === item.category,
                                  )?.label || item.category}
                                </span>
                                :{" "}
                                {Number(item.cratesSold || 0).toLocaleString()}{" "}
                                crates
                                {Number(item.halfCratesSold || 0) > 0
                                  ? ` + ${Number(
                                      item.halfCratesSold,
                                    ).toLocaleString()} half-crates`
                                  : ""}
                                {Number(item.looseEggs || 0) > 0
                                  ? ` + ${Number(
                                      item.looseEggs,
                                    ).toLocaleString()} loose`
                                  : ""}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-xs text-gray-500">
                            Legacy sale
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-4 whitespace-nowrap font-semibold">
                        {formatCurrency(sale.totalAmount)}
                      </td>

                      <td className="px-4 py-4 whitespace-nowrap font-semibold text-green-700">
                        {formatCurrency(sale.amountPaid)}
                      </td>

                      <td className="px-4 py-4 whitespace-nowrap font-semibold text-emerald-700">
                        {formatCurrency(sale.creditApplied)}
                      </td>

                      <td className="px-4 py-4 whitespace-nowrap font-semibold text-red-600">
                        {formatCurrency(sale.balance)}
                      </td>

                      <td className="px-4 py-4">
                        {sale.isVoided ? (
                          <div className="space-y-1">
                            <span
                              className="inline-flex rounded-full bg-rose-100 px-2.5 py-1 text-xs font-semibold text-rose-700"
                              title={sale.voidReason || "Invoice voided"}
                            >
                              Voided
                            </span>
                            {sale.voidedAt && (
                              <p className="whitespace-nowrap text-[11px] text-gray-500">
                                {formatDate(sale.voidedAt)}
                              </p>
                            )}
                          </div>
                        ) : (
                          <span
                            className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                              sale.status === "Paid"
                                ? "bg-green-100 text-green-700"
                                : sale.status === "Part Paid"
                                  ? "bg-yellow-100 text-yellow-700"
                                  : "bg-red-100 text-red-700"
                            }`}
                          >
                            {sale.status}
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-4 whitespace-nowrap">
                        <span
                          className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                            sale.paymentMethod === "Mixed"
                              ? "bg-blue-100 text-blue-700"
                              : "bg-gray-100 text-gray-700"
                          }`}
                        >
                          {sale.paymentMethod || "-"}
                        </span>
                      </td>

                      <td className="px-4 py-4">
                        {Array.isArray(sale.payments) &&
                        sale.payments.length > 0 ? (
                          <div className="min-w-[150px] space-y-1">
                            {sale.payments.map((payment, index) => (
                              <div
                                key={payment._id || index}
                                className="whitespace-nowrap text-xs"
                              >
                                <span className="font-semibold">
                                  {payment.method}:
                                </span>{" "}
                                {formatCurrency(payment.amount)}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-xs text-gray-500">
                            {sale.paymentMethod || "-"}
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-4">
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => handleInvoice(sale)}
                            className="rounded-lg border border-blue-300 px-3 py-1.5 text-xs font-medium text-blue-600 hover:bg-blue-50"
                          >
                            Invoice
                          </button>

                          {!sale.isDeleted && !sale.isVoided && (
                            <>
                              {canManageSales && (
                                <button
                                  type="button"
                                  onClick={() => startEdit(sale)}
                                  className="rounded-lg border border-green-300 px-3 py-1.5 text-xs font-medium text-green-600 hover:bg-green-50"
                                >
                                  Edit
                                </button>
                              )}

                              {isSuperadmin &&
                                hasSaleFinancialHistory(sale) && (
                                  <button
                                    type="button"
                                    onClick={() => handleVoid(sale)}
                                    className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                                  >
                                    Void
                                  </button>
                                )}

                              {isSuperadmin &&
                                !hasSaleFinancialHistory(sale) && (
                                  <button
                                    type="button"
                                    onClick={() => handleDelete(sale)}
                                    className="rounded-lg border border-red-300 px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50"
                                  >
                                    Delete
                                  </button>
                                )}
                            </>
                          )}

                          {isSuperadmin && sale.isDeleted && (
                            <button
                              type="button"
                              onClick={() => handleRestore(sale)}
                              className="rounded-lg border border-green-300 px-3 py-1.5 text-xs font-medium text-green-600 hover:bg-green-50"
                            >
                              Restore
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* PAGINATION */}

            <div className="flex flex-col gap-3 border-t p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-gray-500">
                Showing{" "}
                {filteredSales.length === 0
                  ? 0
                  : (currentPage - 1) * PAGE_SIZE + 1}{" "}
                to {Math.min(currentPage * PAGE_SIZE, filteredSales.length)} of{" "}
                {filteredSales.length}
              </p>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={currentPage === 1}
                  onClick={() =>
                    setCurrentPage((previous) => Math.max(1, previous - 1))
                  }
                  className="rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Previous
                </button>

                <span className="px-2 text-sm text-gray-600">
                  Page {currentPage} of {totalPages}
                </span>

                <button
                  type="button"
                  disabled={currentPage >= totalPages}
                  onClick={() =>
                    setCurrentPage((previous) =>
                      Math.min(totalPages, previous + 1),
                    )
                  }
                  className="rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* SUPERADMIN SUMMARY */}

      {isSuperadmin && (
        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <h2 className="font-semibold text-gray-800">Sales Summary</h2>

          <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-4">
            <div className="rounded-lg bg-green-50 p-4">
              <p className="text-xs text-green-700">Paid</p>
              <p className="mt-1 text-2xl font-bold text-green-800">
                {paidCount}
              </p>
            </div>

            <div className="rounded-lg bg-yellow-50 p-4">
              <p className="text-xs text-yellow-700">Part Paid</p>
              <p className="mt-1 text-2xl font-bold text-yellow-800">
                {partPaidCount}
              </p>
            </div>

            <div className="rounded-lg bg-red-50 p-4">
              <p className="text-xs text-red-700">Unpaid</p>
              <p className="mt-1 text-2xl font-bold text-red-800">
                {unpaidCount}
              </p>
            </div>

            <div className="rounded-lg bg-gray-50 p-4">
              <p className="text-xs text-gray-600">Deleted Records</p>
              <p className="mt-1 text-2xl font-bold text-gray-800">
                {sales.filter((sale) => sale.isDeleted).length}
              </p>
            </div>

            <div className="rounded-lg bg-rose-50 p-4">
              <p className="text-xs text-rose-700">Voided Invoices</p>
              <p className="mt-1 text-2xl font-bold text-rose-800">
                {sales.filter((sale) => sale.isVoided).length}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* QUICK ADD CUSTOMER MODAL */}

      {showQuickAddCustomer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl">
            <div className="mb-5 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-gray-800">
                  Add New Customer
                </h2>
                <p className="text-sm text-gray-500">
                  The new customer will be automatically selected for this sale.
                </p>
              </div>

              <button
                type="button"
                onClick={() => setShowQuickAddCustomer(false)}
                className="rounded-lg px-3 py-2 text-gray-500 hover:bg-gray-100"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateCustomer} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-600">
                  Name
                </label>
                <input
                  name="name"
                  value={newCustomer.name}
                  onChange={handleNewCustomerChange}
                  required
                  autoFocus
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-green-500"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-600">
                    Phone
                  </label>
                  <input
                    name="phone"
                    value={newCustomer.phone}
                    onChange={handleNewCustomerChange}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-green-500"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-600">
                    Email
                  </label>
                  <input
                    type="email"
                    name="email"
                    value={newCustomer.email}
                    onChange={handleNewCustomerChange}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-green-500"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-gray-600">
                  Address
                </label>
                <textarea
                  name="address"
                  value={newCustomer.address}
                  onChange={handleNewCustomerChange}
                  rows={2}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-green-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-gray-600">
                  Customer Type
                </label>
                <select
                  name="customerType"
                  value={newCustomer.customerType}
                  onChange={handleNewCustomerChange}
                  className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm outline-none focus:border-green-500"
                >
                  <option value="Individual">Individual</option>
                  <option value="Supermarket">Supermarket</option>
                  <option value="Restaurant">Restaurant</option>
                  <option value="Hotel">Hotel</option>
                  <option value="Wholesaler">Wholesaler</option>
                  <option value="Retailer">Retailer</option>
                  <option value="Distributor">Distributor</option>
                  <option value="Other">Other</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-gray-600">
                  Notes
                </label>
                <textarea
                  name="notes"
                  value={newCustomer.notes}
                  onChange={handleNewCustomerChange}
                  rows={2}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-green-500"
                />
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowQuickAddCustomer(false)}
                  disabled={savingCustomer}
                  className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100"
                >
                  Cancel
                </button>

                <button
                  type="submit"
                  disabled={savingCustomer}
                  className="rounded-lg bg-green-600 px-5 py-2 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-50"
                >
                  {savingCustomer ? "Creating..." : "Create Customer"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* INVOICE MODAL */}

      {showInvoice && selectedSale && (
        <InvoiceModal
          sale={selectedSale}
          onClose={() => {
            setShowInvoice(false);
            setSelectedSale(null);
          }}
        />
      )}
    </div>
  );
}
